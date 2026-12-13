import mongoose from 'mongoose';
import { Plan } from '../models/plan.model';
import { PlanProduct } from '../models/planProduct.model';
import { Product } from '../models/product.model';
import { ProductVariant } from '../models/productVariant.model';
import { TaxRule } from '../models/taxRule.model';
import { Subscription } from '../models/subscription.model';
import { Money } from '../utils/money';
import { NotFoundError, ConflictError, BadRequestError } from '../middleware/errorHandler';
import type { CreatePlanInput, UpdatePlanInput, PlanQueryInput } from '../validators/plan.validator';

const VALID_BILLING_INTERVALS = ['daily', 'weekly', 'monthly', 'yearly'] as const;

export class PlanService {
  /** Normalize and validate billing interval */
  private static _normalizeBillingInterval(interval: string): 'daily' | 'weekly' | 'monthly' | 'yearly' {
    const normalized = interval.trim().toLowerCase();
    if (!VALID_BILLING_INTERVALS.includes(normalized as any)) {
      throw new BadRequestError('Billing interval must be DAILY, WEEKLY, MONTHLY, or YEARLY');
    }
    return normalized as 'daily' | 'weekly' | 'monthly' | 'yearly';
  }

  /** Validate date range, pricing, and quantities */
  private static _validatePlanFields(params: {
    startDate?: Date | null;
    endDate?: Date | null;
    billingPrice?: number;
    setupFee?: number;
    minimumQuantity?: number;
    trialPeriodDays?: number;
  }): void {
    if (params.billingPrice !== undefined && Money.from(params.billingPrice).isNegative()) {
      throw new BadRequestError('Billing price cannot be negative');
    }
    if (params.setupFee !== undefined && Money.from(params.setupFee).isNegative()) {
      throw new BadRequestError('Setup fee cannot be negative');
    }
    if (params.minimumQuantity !== undefined && (!Number.isInteger(params.minimumQuantity) || params.minimumQuantity < 1)) {
      throw new BadRequestError('Minimum quantity must be an integer of at least 1');
    }
    if (params.trialPeriodDays !== undefined && (!Number.isInteger(params.trialPeriodDays) || params.trialPeriodDays < 0)) {
      throw new BadRequestError('Trial period days cannot be negative');
    }
    if (params.startDate && params.endDate && new Date(params.endDate) < new Date(params.startDate)) {
      throw new BadRequestError('End date must be on or after start date');
    }
  }

  /** List plans with pagination, search and filters */
  static async list(query: PlanQueryInput): Promise<{
    plans: any[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const { page, limit, search, status, billingInterval, isPublic, onlyAvailable, sortBy, sortOrder } = query;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    if (status) filter.status = status;
    if (billingInterval) filter.billingCycle = PlanService._normalizeBillingInterval(billingInterval);
    if (isPublic !== undefined) filter.isPublic = isPublic;
    if (onlyAvailable) {
      const now = new Date();
      filter.status = 'active';
      filter.startDate = { $lte: now };
      filter.$and = [
        ...(filter.$and || []),
        { $or: [{ endDate: null }, { endDate: { $exists: false } }, { endDate: { $gte: now } }] },
      ];
    }
    if (search) {
      filter.$or = [
        { name: new RegExp(search, 'i') },
        { code: new RegExp(search, 'i') },
        { description: new RegExp(search, 'i') },
      ];
    }

    const sortField = sortBy === 'billingPrice' ? 'basePrice' : sortBy === 'billingInterval' ? 'billingCycle' : sortBy;
    const sort: Record<string, 1 | -1> = { [sortField]: sortOrder === 'asc' ? 1 : -1 };

    const [plans, total] = await Promise.all([
      Plan.find(filter)
        .populate('taxRule', 'name code rate taxType')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Plan.countDocuments(filter),
    ]);

    // Attach products for each plan
    const planIds = plans.map((p: any) => p._id);
    const planProducts = await PlanProduct.find({ plan: { $in: planIds } })
      .populate('product', 'name code salesPrice status')
      .populate('variant', 'name value price')
      .lean();

    const ppMap: Record<string, any[]> = {};
    planProducts.forEach((pp: any) => {
      const key = pp.plan.toString();
      if (!ppMap[key]) ppMap[key] = [];
      ppMap[key].push(pp);
    });

    const enriched = plans.map((p: any) =>
      Money.transformDecimal128({
        ...p,
        products: ppMap[p._id.toString()] ?? [],
      })
    );

    return { plans: enriched, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /** Get single plan */
  static async getById(id: string): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid plan ID');
    const plan = await Plan.findById(id)
      .populate('taxRule', 'name code rate taxType')
      .lean();
    if (!plan) throw new NotFoundError('Plan not found');

    const planProducts = await PlanProduct.find({ plan: id })
      .populate('product', 'name code salesPrice type category status')
      .populate('variant', 'name value price priceAdjustment')
      .sort({ sortOrder: 1 })
      .lean();

    return Money.transformDecimal128({ ...plan, products: planProducts });
  }

  /** Create a plan */
  static async create(input: CreatePlanInput): Promise<any> {
    const billingCycle = PlanService._normalizeBillingInterval(input.billingInterval);
    PlanService._validatePlanFields({
      startDate: input.startDate,
      endDate: input.endDate,
      billingPrice: input.billingPrice,
      setupFee: input.setupFee,
      minimumQuantity: input.minimumQuantity,
      trialPeriodDays: input.trialPeriodDays,
    });

    if (input.taxRule) {
      if (!mongoose.Types.ObjectId.isValid(input.taxRule)) {
        throw new BadRequestError('Invalid tax rule ID');
      }
      const taxExists = await TaxRule.exists({ _id: input.taxRule });
      if (!taxExists) throw new NotFoundError('Referenced tax rule not found');
    }

    const existing = await Plan.findOne({ code: input.code.toUpperCase() });
    if (existing) throw new ConflictError(`A plan with code "${input.code}" already exists`);

    const planData: Record<string, any> = {
      name: input.name,
      code: input.code.toUpperCase(),
      description: input.description,
      billingCycle,
      billingInterval: 1,
      basePrice: Money.toDecimal128(input.billingPrice),
      currency: input.currency ?? 'USD',
      trialPeriodDays: input.trialPeriodDays ?? 0,
      setupFee: Money.toDecimal128(input.setupFee ?? 0),
      status: input.status ?? 'active',
      isPublic: input.isPublic ?? true,
      startDate: input.startDate,
      endDate: input.endDate ?? null,
      minimumQuantity: input.minimumQuantity ?? 1,
      autoClose: input.autoClose ?? true,
      allowEarlyClosure: input.allowEarlyClosure ?? false,
      allowPause: input.allowPause ?? false,
      allowRenewal: input.allowRenewal ?? true,
      metadata: {},
    };

    if (input.taxRule) planData.taxRule = input.taxRule;

    const plan = await Plan.create(planData);

    // Add products
    if (input.products && input.products.length > 0) {
      await PlanService._syncPlanProducts(plan._id.toString(), input.products);
    }

    return PlanService.getById(plan._id.toString());
  }

  /** Update a plan */
  static async update(id: string, input: UpdatePlanInput): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid plan ID');
    const plan = await Plan.findById(id);
    if (!plan) throw new NotFoundError('Plan not found');

    const effectiveStartDate = input.startDate ?? plan.startDate;
    const effectiveEndDate = input.endDate !== undefined ? input.endDate : plan.endDate;

    PlanService._validatePlanFields({
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
      billingPrice: input.billingPrice,
      setupFee: input.setupFee,
      minimumQuantity: input.minimumQuantity,
      trialPeriodDays: input.trialPeriodDays,
    });

    if (input.taxRule) {
      if (!mongoose.Types.ObjectId.isValid(input.taxRule)) {
        throw new BadRequestError('Invalid tax rule ID');
      }
      const taxExists = await TaxRule.exists({ _id: input.taxRule });
      if (!taxExists) throw new NotFoundError('Referenced tax rule not found');
    }

    if (input.code && input.code.toUpperCase() !== plan.code) {
      const conflict = await Plan.findOne({ code: input.code.toUpperCase(), _id: { $ne: id } });
      if (conflict) throw new ConflictError(`A plan with code "${input.code}" already exists`);
    }

    const updateData: Record<string, any> = { ...input };
    if (input.billingPrice !== undefined) updateData.basePrice = Money.toDecimal128(input.billingPrice);
    if (input.setupFee !== undefined) updateData.setupFee = Money.toDecimal128(input.setupFee);
    if (input.billingInterval !== undefined) {
      updateData.billingCycle = PlanService._normalizeBillingInterval(input.billingInterval);
    }
    if (input.code) updateData.code = input.code.toUpperCase();

    // Remove input-only keys that don't map directly to model fields
    delete updateData.billingPrice;
    delete updateData.billingInterval;
    delete updateData.products;

    const unsetData: Record<string, 1> = {};
    if (input.taxRule === null) {
      delete updateData.taxRule;
      unsetData.taxRule = 1;
    }

    const updateQuery: Record<string, any> = { $set: updateData };
    if (Object.keys(unsetData).length > 0) updateQuery.$unset = unsetData;

    await Plan.findByIdAndUpdate(id, updateQuery, { new: true, runValidators: true });

    if (input.products !== undefined) {
      await PlanService._syncPlanProducts(id, input.products);
    }

    return PlanService.getById(id);
  }

  /** Archive a plan */
  static async archive(id: string): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid plan ID');
    const plan = await Plan.findByIdAndUpdate(id, { $set: { status: 'archived' } }, { new: true });
    if (!plan) throw new NotFoundError('Plan not found');
    return plan;
  }

  /** Delete a plan */
  static async delete(id: string): Promise<boolean> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid plan ID');
    const plan = await Plan.findById(id);
    if (!plan) throw new NotFoundError('Plan not found');

    const activeSub = await Subscription.exists({
      plan: id,
      status: { $in: ['trialing', 'active', 'paused', 'past_due'] },
    });
    if (activeSub) {
      throw new ConflictError('Cannot delete plan referenced by active subscriptions. Archive it instead.');
    }

    await PlanProduct.deleteMany({ plan: id });
    await Plan.findByIdAndDelete(id);
    return true;
  }

  /**
   * Check if a plan is available for new subscriptions (and optionally meets minimum quantity).
   * Prevents inactive, upcoming, or expired plans from being selected.
   */
  static async isAvailable(
    id: string,
    requestedQuantity?: number
  ): Promise<{ available: boolean; reason?: string; minimumQuantity?: number }> {
    if (!mongoose.Types.ObjectId.isValid(id)) return { available: false, reason: 'Invalid plan ID' };
    const plan = await Plan.findById(id).lean();
    if (!plan) return { available: false, reason: 'Plan not found' };
    if (plan.status !== 'active') return { available: false, reason: `Plan is ${plan.status}` };

    const now = new Date();
    const startDate = (plan as any).startDate;
    const endDate = (plan as any).endDate;

    if (startDate && now < new Date(startDate)) {
      return { available: false, reason: 'Plan has not started yet' };
    }
    if (endDate && now > new Date(endDate)) {
      return { available: false, reason: 'Plan has expired' };
    }

    const minQty = (plan as any).minimumQuantity ?? 1;
    if (requestedQuantity !== undefined && requestedQuantity < minQty) {
      return {
        available: false,
        reason: `Requested quantity (${requestedQuantity}) is below plan minimum quantity (${minQty})`,
        minimumQuantity: minQty,
      };
    }

    return { available: true, minimumQuantity: minQty };
  }

  /**
   * Reusable guard for subscription & quotation modules.
   * Throws BadRequestError / NotFoundError if plan cannot be selected or quantity < minimumQuantity.
   */
  static async assertAvailableForSubscription(id: string, requestedQuantity?: number): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid plan ID');
    const plan = await PlanService.getById(id);
    const check = await PlanService.isAvailable(id, requestedQuantity);
    if (!check.available) {
      throw new BadRequestError(check.reason || 'Plan is not available for new subscriptions');
    }
    return plan;
  }

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  private static async _syncPlanProducts(planId: string, products: CreatePlanInput['products']): Promise<void> {
    if (!products || products.length === 0) {
      await PlanProduct.deleteMany({ plan: planId });
      return;
    }

    // Validate product IDs
    const productIds = products.map((p) => p.product);
    for (const pid of productIds) {
      if (!mongoose.Types.ObjectId.isValid(pid)) {
        throw new BadRequestError(`Invalid product ID "${pid}"`);
      }
    }
    const validProducts = await Product.find({ _id: { $in: productIds } }).select('_id').lean();
    const validSet = new Set(validProducts.map((p: any) => p._id.toString()));

    for (const pp of products) {
      if (!validSet.has(pp.product)) {
        throw new BadRequestError(`Product "${pp.product}" not found`);
      }
      if (!Number.isInteger(pp.quantity) || pp.quantity < 1) {
        throw new BadRequestError('Attached product quantity must be at least 1');
      }
      if (pp.unitPriceOverride !== undefined && Money.from(pp.unitPriceOverride).isNegative()) {
        throw new BadRequestError('Attached product unit price override cannot be negative');
      }
      if (pp.variant) {
        if (!mongoose.Types.ObjectId.isValid(pp.variant)) {
          throw new BadRequestError(`Invalid variant ID "${pp.variant}"`);
        }
        const variantExists = await ProductVariant.exists({ _id: pp.variant, product: pp.product });
        if (!variantExists) {
          throw new BadRequestError(`Variant "${pp.variant}" not found for product "${pp.product}"`);
        }
      }
    }

    // Replace all plan_products
    await PlanProduct.deleteMany({ plan: planId });
    const docs = products.map((pp) => ({
      plan: planId,
      product: pp.product,
      variant: pp.variant || undefined,
      quantity: pp.quantity,
      unitPriceOverride: pp.unitPriceOverride !== undefined ? Money.toDecimal128(pp.unitPriceOverride) : undefined,
      isOptional: pp.isOptional,
      pricingType: pp.pricingType,
      sortOrder: pp.sortOrder,
    }));
    await PlanProduct.insertMany(docs);
  }
}
