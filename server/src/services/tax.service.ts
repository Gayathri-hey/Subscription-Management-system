import mongoose from 'mongoose';
import { TaxRule } from '../models/taxRule.model';
import { Money, Decimal } from '../utils/money';
import { NotFoundError, ConflictError, BadRequestError } from '../middleware/errorHandler';
import type { CreateTaxRuleInput, UpdateTaxRuleInput, TaxRuleQueryInput } from '../validators/tax.validator';

// ─── Tax Calculation Result ────────────────────────────────────────────────────

export interface TaxCalculationResult {
  taxRuleId: string;
  taxRuleName: string;
  taxType: string;
  ratePercentage: string;
  isInclusive: boolean;
  isCompound: boolean;
  baseAmount: string;
  taxAmount: string;
  totalAmount: string;
}

export interface MultiTaxCalculationResult {
  baseAmount: string;
  taxTotal: string;
  totalAmount: string;
  breakdown: TaxCalculationResult[];
}

// ─── Tax Service (Reusable Backend Service) ────────────────────────────────────

export class TaxService {
  /** Validate tax rate and effective date range */
  private static _validateTaxRuleFields(params: {
    rate?: number;
    effectiveFrom?: Date | null;
    effectiveUntil?: Date | null;
  }): void {
    if (params.rate !== undefined) {
      const rateDec = Money.from(params.rate);
      if (rateDec.isNegative() || rateDec.greaterThan(100)) {
        throw new BadRequestError('Tax rate must be between 0 and 100 percent');
      }
    }
    if (
      params.effectiveFrom &&
      params.effectiveUntil &&
      new Date(params.effectiveUntil) < new Date(params.effectiveFrom)
    ) {
      throw new BadRequestError('Effective until date must be on or after effective from date');
    }
  }

  /** List tax rules with pagination and filters */
  static async list(query: TaxRuleQueryInput) {
    const { page, limit, search, status, taxType, country, sortBy, sortOrder } = query;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    if (status) filter.status = status;
    if (taxType) filter.taxType = taxType;
    if (country) filter.country = country.toUpperCase();
    if (search) {
      filter.$or = [
        { name: new RegExp(search, 'i') },
        { code: new RegExp(search, 'i') },
        { country: new RegExp(search, 'i') },
      ];
    }

    const sort: Record<string, 1 | -1> = { [sortBy]: sortOrder === 'asc' ? 1 : -1 };

    const [taxRules, total] = await Promise.all([
      TaxRule.find(filter).sort(sort).skip(skip).limit(limit).lean(),
      TaxRule.countDocuments(filter),
    ]);

    return {
      taxRules: Money.transformDecimal128(taxRules),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /** Get single tax rule */
  static async getById(id: string) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid tax rule ID');
    const taxRule = await TaxRule.findById(id).lean();
    if (!taxRule) throw new NotFoundError('Tax rule not found');
    return Money.transformDecimal128(taxRule);
  }

  /** Create tax rule */
  static async create(input: CreateTaxRuleInput): Promise<any> {
    const effectiveFrom = input.effectiveFrom ?? new Date();
    TaxService._validateTaxRuleFields({
      rate: input.rate,
      effectiveFrom,
      effectiveUntil: input.effectiveUntil,
    });

    const existing = await TaxRule.findOne({ code: input.code.toUpperCase() });
    if (existing) throw new ConflictError(`A tax rule with code "${input.code}" already exists`);

    const taxRule = await TaxRule.create({
      name: input.name,
      code: input.code.toUpperCase(),
      taxType: input.taxType,
      rate: Money.toRateDecimal128(input.rate),
      country: input.country.toUpperCase(),
      state: input.state?.toUpperCase(),
      postalCode: input.postalCode,
      isCompound: input.isCompound ?? false,
      isInclusive: input.isInclusive ?? false,
      status: input.status ?? 'active',
      effectiveFrom,
      effectiveUntil: input.effectiveUntil ?? null,
    });

    return taxRule;
  }

  /** Update tax rule */
  static async update(id: string, input: UpdateTaxRuleInput): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid tax rule ID');
    const taxRule = await TaxRule.findById(id);
    if (!taxRule) throw new NotFoundError('Tax rule not found');

    const effectiveFrom = input.effectiveFrom ?? taxRule.effectiveFrom;
    const effectiveUntil = input.effectiveUntil !== undefined ? input.effectiveUntil : taxRule.effectiveUntil;

    TaxService._validateTaxRuleFields({
      rate: input.rate,
      effectiveFrom,
      effectiveUntil,
    });

    if (input.code && input.code.toUpperCase() !== taxRule.code) {
      const conflict = await TaxRule.findOne({ code: input.code.toUpperCase(), _id: { $ne: id } });
      if (conflict) throw new ConflictError(`A tax rule with code "${input.code}" already exists`);
    }

    const updateData: Record<string, any> = { ...input };
    if (input.rate !== undefined) updateData.rate = Money.toRateDecimal128(input.rate);
    if (input.code) updateData.code = input.code.toUpperCase();
    if (input.country) updateData.country = input.country.toUpperCase();
    if (input.state) updateData.state = input.state.toUpperCase();

    const updated = await TaxRule.findByIdAndUpdate(id, { $set: updateData }, { new: true, runValidators: true });
    return updated;
  }

  /** Toggle status */
  static async toggleStatus(id: string, status: 'active' | 'inactive' | 'deprecated'): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid tax rule ID');
    const taxRule = await TaxRule.findByIdAndUpdate(id, { $set: { status } }, { new: true });
    if (!taxRule) throw new NotFoundError('Tax rule not found');
    return taxRule;
  }

  /**
   * Core reusable tax calculation engine.
   * Handles both tax-inclusive and tax-exclusive scenarios.
   * Uses precise Decimal.js arithmetic throughout.
   */
  static async calculate(
    amount: number | string | Decimal,
    taxRuleId: string,
    quantity: number = 1
  ): Promise<TaxCalculationResult> {
    if (!mongoose.Types.ObjectId.isValid(taxRuleId)) throw new BadRequestError('Invalid tax rule ID');
    if (Money.from(amount).isNegative()) throw new BadRequestError('Amount cannot be negative');
    if (quantity < 1) throw new BadRequestError('Quantity must be at least 1');

    const taxRule = await TaxRule.findById(taxRuleId).lean();
    if (!taxRule) throw new NotFoundError('Tax rule not found');
    if (taxRule.status !== 'active') throw new BadRequestError(`Tax rule "${taxRule.name}" is not active`);

    const now = new Date();
    if (taxRule.effectiveFrom && now < taxRule.effectiveFrom) {
      throw new BadRequestError(`Tax rule "${taxRule.name}" is not yet effective`);
    }
    if (taxRule.effectiveUntil && now > taxRule.effectiveUntil) {
      throw new BadRequestError(`Tax rule "${taxRule.name}" has expired`);
    }

    const qty = new Decimal(quantity);
    const inputAmount = Money.round(Money.multiply(amount, qty));
    const rate = Money.from(taxRule.rate);

    let baseAmount: Decimal;
    let taxAmount: Decimal;
    let totalAmount: Decimal;

    if (taxRule.isInclusive) {
      // Tax is already included in the price
      // Extract pre-tax base: preTax = round(inputAmount / (1 + rate/100))
      const taxFactor = new Decimal(1).plus(rate.dividedBy(100));
      const preTaxAmount = Money.round(inputAmount.dividedBy(taxFactor));
      baseAmount = preTaxAmount;
      taxAmount = Money.round(inputAmount.minus(preTaxAmount));
      totalAmount = Money.round(inputAmount);
    } else {
      // Tax is added on top
      baseAmount = inputAmount;
      taxAmount = Money.round(Money.percentage(inputAmount, rate));
      totalAmount = Money.round(inputAmount.plus(taxAmount));
    }

    return {
      taxRuleId,
      taxRuleName: taxRule.name,
      taxType: taxRule.taxType,
      ratePercentage: Money.format(rate, 4),
      isInclusive: taxRule.isInclusive,
      isCompound: taxRule.isCompound,
      baseAmount: Money.format(baseAmount),
      taxAmount: Money.format(taxAmount),
      totalAmount: Money.format(totalAmount),
    };
  }

  /**
   * Calculate multiple taxes on an amount (supports non-compound and compound taxes).
   * Non-compound taxes apply to the base amount; compound taxes apply to (baseAmount + non-compound taxes).
   */
  static async calculateMultiple(
    amount: number | string | Decimal,
    taxRuleIds: string[],
    quantity: number = 1
  ): Promise<MultiTaxCalculationResult> {
    if (Money.from(amount).isNegative()) throw new BadRequestError('Amount cannot be negative');
    if (quantity < 1) throw new BadRequestError('Quantity must be at least 1');

    const baseAmount = Money.round(Money.multiply(amount, new Decimal(quantity)));
    if (taxRuleIds.length === 0) {
      return {
        baseAmount: Money.format(baseAmount),
        taxTotal: '0.00',
        totalAmount: Money.format(baseAmount),
        breakdown: [],
      };
    }

    // Fetch and validate all rules first
    const rules: any[] = [];
    for (const id of taxRuleIds) {
      if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError(`Invalid tax rule ID: ${id}`);
      const rule = await TaxRule.findById(id).lean();
      if (!rule) throw new NotFoundError(`Tax rule not found: ${id}`);
      if (rule.status !== 'active') throw new BadRequestError(`Tax rule "${rule.name}" is not active`);
      const now = new Date();
      if (rule.effectiveFrom && now < rule.effectiveFrom) {
        throw new BadRequestError(`Tax rule "${rule.name}" is not yet effective`);
      }
      if (rule.effectiveUntil && now > rule.effectiveUntil) {
        throw new BadRequestError(`Tax rule "${rule.name}" has expired`);
      }
      rules.push(rule);
    }

    const nonCompound = rules.filter((r) => !r.isCompound);
    const compound = rules.filter((r) => r.isCompound);

    const breakdown: TaxCalculationResult[] = [];
    let nonCompoundTaxSum = new Decimal(0);

    for (const rule of nonCompound) {
      const rate = Money.from(rule.rate);
      let lineBase: Decimal;
      let taxAmount: Decimal;
      let totalAmount: Decimal;
      if (rule.isInclusive) {
        const taxFactor = new Decimal(1).plus(rate.dividedBy(100));
        const preTax = Money.round(baseAmount.dividedBy(taxFactor));
        lineBase = preTax;
        taxAmount = Money.round(baseAmount.minus(preTax));
        totalAmount = baseAmount;
      } else {
        lineBase = baseAmount;
        taxAmount = Money.round(Money.percentage(baseAmount, rate));
        totalAmount = Money.round(baseAmount.plus(taxAmount));
        nonCompoundTaxSum = nonCompoundTaxSum.plus(taxAmount);
      }

      breakdown.push({
        taxRuleId: rule._id.toString(),
        taxRuleName: rule.name,
        taxType: rule.taxType,
        ratePercentage: Money.format(rate, 4),
        isInclusive: rule.isInclusive,
        isCompound: rule.isCompound,
        baseAmount: Money.format(lineBase),
        taxAmount: Money.format(taxAmount),
        totalAmount: Money.format(totalAmount),
      });
    }

    let compoundTaxSum = new Decimal(0);
    const compoundBase = Money.round(baseAmount.plus(nonCompoundTaxSum));
    for (const rule of compound) {
      const rate = Money.from(rule.rate);
      const taxAmount = Money.round(Money.percentage(compoundBase, rate));
      compoundTaxSum = compoundTaxSum.plus(taxAmount);
      breakdown.push({
        taxRuleId: rule._id.toString(),
        taxRuleName: rule.name,
        taxType: rule.taxType,
        ratePercentage: Money.format(rate, 4),
        isInclusive: rule.isInclusive,
        isCompound: rule.isCompound,
        baseAmount: Money.format(compoundBase),
        taxAmount: Money.format(taxAmount),
        totalAmount: Money.format(compoundBase.plus(taxAmount)),
      });
    }

    const taxTotal = Money.round(
      breakdown.reduce((acc, item) => acc.plus(Money.from(item.taxAmount)), new Decimal(0))
    );
    const exclusiveAdditions = Money.round(nonCompoundTaxSum.plus(compoundTaxSum));
    const totalAmount = Money.round(baseAmount.plus(exclusiveAdditions));

    return {
      baseAmount: Money.format(baseAmount),
      taxTotal: Money.format(taxTotal),
      totalAmount: Money.format(totalAmount),
      breakdown,
    };
  }

  /**
   * Apply tax to a line item (used by billing/invoice modules).
   * Returns Decimal values for database storage.
   */
  static async applyToLineItem(
    unitPrice: number | string | Decimal,
    quantity: number,
    taxRuleId: string
  ): Promise<{
    lineSubtotal: Decimal;
    taxAmount: Decimal;
    lineTotal: Decimal;
    taxRateSnapshot: Decimal;
  }> {
    if (!mongoose.Types.ObjectId.isValid(taxRuleId)) throw new BadRequestError('Invalid tax rule ID');
    const taxRule = await TaxRule.findById(taxRuleId).lean();
    if (!taxRule) throw new NotFoundError('Tax rule not found');
    if (taxRule.status !== 'active') throw new BadRequestError(`Tax rule "${taxRule.name}" is not active`);

    const result = Money.calculateLineItem({
      quantity,
      unitPrice,
      taxRatePercentage: taxRule.rate,
      isTaxInclusive: taxRule.isInclusive,
    });

    return {
      lineSubtotal: result.lineSubtotal,
      taxAmount: result.taxAmount,
      lineTotal: result.lineTotal,
      taxRateSnapshot: Money.from(taxRule.rate),
    };
  }

  /**
   * Get applicable tax rules for a given country/state.
   * Useful for subscription and invoice modules.
   */
  static async getApplicableRules(country: string, state?: string): Promise<any[]> {
    const now = new Date();
    const filter: Record<string, any> = {
      country: country.toUpperCase(),
      status: 'active',
      effectiveFrom: { $lte: now },
      $or: [{ effectiveUntil: null }, { effectiveUntil: { $exists: false } }, { effectiveUntil: { $gte: now } }],
    };
    if (state) filter.state = state.toUpperCase();
    const rules = await TaxRule.find(filter).lean();
    return Money.transformDecimal128(rules);
  }
}
