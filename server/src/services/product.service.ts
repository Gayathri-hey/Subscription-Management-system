import crypto from 'crypto';
import mongoose from 'mongoose';
import { Product } from '../models/product.model';
import { ProductVariant } from '../models/productVariant.model';
import { TaxRule } from '../models/taxRule.model';
import { SubscriptionItem } from '../models/subscriptionItem.model';
import { Subscription } from '../models/subscription.model';
import { Money, Decimal } from '../utils/money';
import { NotFoundError, ConflictError, BadRequestError } from '../middleware/errorHandler';
import type {
  CreateProductInput,
  UpdateProductInput,
  ProductQueryInput,
  CreateVariantInput,
  UpdateVariantInput,
} from '../validators/product.validator';

// ─── Product Service ───────────────────────────────────────────────────────────

export class ProductService {
  /**
   * Reusable precise decimal helper for calculating variant final price:
   * finalPrice = baseSalesPrice + priceAdjustment
   */
  static calculateVariantPrice(
    baseSalesPrice: mongoose.Types.Decimal128 | Decimal | string | number,
    priceAdjustment: mongoose.Types.Decimal128 | Decimal | string | number
  ): Decimal {
    const base = Money.from(baseSalesPrice);
    const adjustment = Money.from(priceAdjustment);
    if (base.isNegative()) {
      throw new BadRequestError('Base sales price cannot be negative');
    }
    const finalPrice = Money.round(Money.add(base, adjustment));
    if (finalPrice.isNegative()) {
      throw new BadRequestError('Calculated variant price cannot be negative');
    }
    return finalPrice;
  }

  /**
   * Reusable price resolution for subscription & billing modules.
   */
  static async getEffectivePrice(productId: string, variantId?: string): Promise<{
    productId: string;
    variantId?: string;
    basePrice: string;
    priceAdjustment: string;
    finalPrice: string;
    taxRule?: any;
  }> {
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      throw new BadRequestError('Invalid product ID');
    }
    const product = await Product.findById(productId).populate('taxRule', 'name code rate taxType isInclusive').lean();
    if (!product) throw new NotFoundError('Product not found');
    if (product.status !== 'active') {
      throw new BadRequestError(`Product "${product.name}" is ${product.status} and cannot be selected`);
    }

    const base = Money.from((product as any).salesPrice ?? 0);

    if (!variantId) {
      return {
        productId,
        basePrice: Money.format(base),
        priceAdjustment: '0.00',
        finalPrice: Money.format(base),
        taxRule: product.taxRule ? Money.transformDecimal128(product.taxRule) : undefined,
      };
    }

    if (!mongoose.Types.ObjectId.isValid(variantId)) {
      throw new BadRequestError('Invalid variant ID');
    }
    const variant = await ProductVariant.findOne({ _id: variantId, product: productId }).lean();
    if (!variant) throw new NotFoundError('Variant not found for this product');
    if (variant.status !== 'active') {
      throw new BadRequestError(`Variant "${variant.name}: ${variant.value}" is ${variant.status}`);
    }

    const adjustment = Money.from((variant as any).priceAdjustment ?? 0);
    const finalPrice = ProductService.calculateVariantPrice(base, adjustment);

    return {
      productId,
      variantId,
      basePrice: Money.format(base),
      priceAdjustment: Money.format(adjustment),
      finalPrice: Money.format(finalPrice),
      taxRule: product.taxRule ? Money.transformDecimal128(product.taxRule) : undefined,
    };
  }

  /** List products with pagination, search and filters */
  static async list(query: ProductQueryInput) {
    const { page, limit, search, status, category, type, sortBy, sortOrder } = query;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    if (status) filter.status = status;
    if (category) filter.category = new RegExp(category, 'i');
    if (type) filter.type = new RegExp(type, 'i');
    if (search) {
      filter.$or = [
        { name: new RegExp(search, 'i') },
        { code: new RegExp(search, 'i') },
        { category: new RegExp(search, 'i') },
        { type: new RegExp(search, 'i') },
        { description: new RegExp(search, 'i') },
      ];
    }

    const sortField = sortBy === 'salesPrice' ? 'salesPrice' : sortBy;
    const sort: Record<string, 1 | -1> = { [sortField]: sortOrder === 'asc' ? 1 : -1 };

    const [products, total] = await Promise.all([
      Product.find(filter)
        .populate('taxRule', 'name code rate taxType')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(filter),
    ]);

    // Fetch variant counts
    const productIds = products.map((p: any) => p._id);
    const variantCounts = await ProductVariant.aggregate([
      { $match: { product: { $in: productIds }, status: { $ne: 'discontinued' } } },
      { $group: { _id: '$product', count: { $sum: 1 } } },
    ]);
    const countMap: Record<string, number> = {};
    variantCounts.forEach((v: any) => {
      countMap[v._id.toString()] = v.count;
    });

    const enriched = products.map((p: any) =>
      Money.transformDecimal128({
        ...p,
        variantsCount: countMap[p._id.toString()] ?? 0,
      })
    );

    return { products: enriched, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /** Get a single product by ID with variants */
  static async getById(id: string): Promise<any> {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new BadRequestError('Invalid product ID');
    }
    const product = await Product.findById(id)
      .populate('taxRule', 'name code rate taxType')
      .lean();
    if (!product) throw new NotFoundError('Product not found');

    const variants = await ProductVariant.find({ product: id }).sort({ createdAt: 1 }).lean();
    return Money.transformDecimal128({ ...product, variants });
  }

  /** Create a new product */
  static async create(input: CreateProductInput, createdBy?: string) {
    if (Money.from(input.salesPrice).isNegative()) {
      throw new BadRequestError('Sales price cannot be negative');
    }
    if (input.costPrice !== undefined && Money.from(input.costPrice).isNegative()) {
      throw new BadRequestError('Cost price cannot be negative');
    }

    if (input.taxRule) {
      if (!mongoose.Types.ObjectId.isValid(input.taxRule)) {
        throw new BadRequestError('Invalid tax rule ID');
      }
      const taxExists = await TaxRule.exists({ _id: input.taxRule });
      if (!taxExists) throw new NotFoundError('Referenced tax rule not found');
    }

    // Check for duplicate code
    const existing = await Product.findOne({ code: input.code.toUpperCase() });
    if (existing) throw new ConflictError(`A product with code "${input.code}" already exists`);

    const productData: Record<string, any> = {
      name: input.name,
      code: input.code.toUpperCase(),
      description: input.description,
      category: input.category,
      type: input.type,
      salesPrice: Money.toDecimal128(input.salesPrice),
      costPrice: input.costPrice !== undefined ? Money.toDecimal128(input.costPrice) : undefined,
      notes: input.notes,
      status: input.status,
      isRecurring: input.isRecurring,
      slug: input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now(),
    };

    if (input.taxRule) productData.taxRule = input.taxRule;
    if (createdBy) productData.createdBy = createdBy;

    const product = await Product.create(productData);
    return product;
  }

  /** Update a product */
  static async update(id: string, input: UpdateProductInput) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid product ID');
    const product = await Product.findById(id);
    if (!product) throw new NotFoundError('Product not found');

    if (input.salesPrice !== undefined && Money.from(input.salesPrice).isNegative()) {
      throw new BadRequestError('Sales price cannot be negative');
    }
    if (input.costPrice !== undefined && Money.from(input.costPrice).isNegative()) {
      throw new BadRequestError('Cost price cannot be negative');
    }

    if (input.taxRule) {
      if (!mongoose.Types.ObjectId.isValid(input.taxRule)) {
        throw new BadRequestError('Invalid tax rule ID');
      }
      const taxExists = await TaxRule.exists({ _id: input.taxRule });
      if (!taxExists) throw new NotFoundError('Referenced tax rule not found');
    }

    if (input.code && input.code.toUpperCase() !== product.code) {
      const conflict = await Product.findOne({ code: input.code.toUpperCase(), _id: { $ne: id } });
      if (conflict) throw new ConflictError(`A product with code "${input.code}" already exists`);
    }

    const updateData: Record<string, any> = { ...input };
    if (input.code) updateData.code = input.code.toUpperCase();
    if (input.salesPrice !== undefined) updateData.salesPrice = Money.toDecimal128(input.salesPrice);
    if (input.costPrice !== undefined) updateData.costPrice = Money.toDecimal128(input.costPrice);

    // If salesPrice changed, verify & recalculate all existing variant prices
    let variantUpdates: Array<{ id: any; price: mongoose.Types.Decimal128 }> = [];
    if (input.salesPrice !== undefined) {
      const variants = await ProductVariant.find({ product: id }).lean();
      variantUpdates = variants.map((v: any) => {
        const recalculated = ProductService.calculateVariantPrice(input.salesPrice!, v.priceAdjustment ?? 0);
        return { id: v._id, price: Money.toDecimal128(recalculated) };
      });
    }

    const unsetData: Record<string, 1> = {};
    if (input.taxRule === null) {
      delete updateData.taxRule;
      unsetData.taxRule = 1;
    }

    const updateQuery: Record<string, any> = { $set: updateData };
    if (Object.keys(unsetData).length > 0) updateQuery.$unset = unsetData;

    const updated = await Product.findByIdAndUpdate(id, updateQuery, { new: true, runValidators: true })
      .populate('taxRule', 'name code rate taxType');

    if (variantUpdates.length > 0) {
      await ProductVariant.bulkWrite(
        variantUpdates.map((vu) => ({
          updateOne: {
            filter: { _id: vu.id },
            update: { $set: { price: vu.price } },
          },
        }))
      );
    }

    return updated;
  }

  /** Archive a product */
  static async archive(id: string) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid product ID');
    const product = await Product.findByIdAndUpdate(id, { $set: { status: 'archived' } }, { new: true });
    if (!product) throw new NotFoundError('Product not found');
    return product;
  }

  /** Delete a product (admin only, checks for active subscription dependencies) */
  static async delete(id: string) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw new BadRequestError('Invalid product ID');
    const product = await Product.findById(id);
    if (!product) throw new NotFoundError('Product not found');

    const activeSubItems = await SubscriptionItem.find({ product: id }).select('subscription').lean();
    if (activeSubItems.length > 0) {
      const subIds = activeSubItems.map((item) => item.subscription);
      const activeSub = await Subscription.exists({
        _id: { $in: subIds },
        status: { $in: ['trialing', 'active', 'paused', 'past_due'] },
      });
      if (activeSub) {
        throw new ConflictError('Cannot delete product referenced by active subscriptions. Archive it instead.');
      }
    }

    // Remove variants
    await ProductVariant.deleteMany({ product: id });
    await Product.findByIdAndDelete(id);
    return true;
  }

  // ─── Variant Sub-operations ──────────────────────────────────────────────────

  /** Get all variants for a product */
  static async getVariants(productId: string) {
    if (!mongoose.Types.ObjectId.isValid(productId)) throw new BadRequestError('Invalid product ID');
    const product = await Product.findById(productId).lean();
    if (!product) throw new NotFoundError('Product not found');
    const variants = await ProductVariant.find({ product: productId }).sort({ createdAt: 1 }).lean();
    return Money.transformDecimal128(variants);
  }

  /** Add a variant to a product */
  static async createVariant(productId: string, input: CreateVariantInput) {
    if (!mongoose.Types.ObjectId.isValid(productId)) throw new BadRequestError('Invalid product ID');
    const product = await Product.findById(productId).lean();
    if (!product) throw new NotFoundError('Product not found');

    // Calculate variant price: salesPrice + priceAdjustment
    const variantPrice = ProductService.calculateVariantPrice(
      (product as any).salesPrice ?? 0,
      input.priceAdjustment
    );

    // Determine SKU safely (no collision after deletes)
    let sku = input.sku?.toUpperCase();
    if (sku) {
      const existingSku = await ProductVariant.findOne({ sku }).lean();
      if (existingSku) throw new ConflictError(`Variant with SKU "${sku}" already exists`);
    } else {
      const slugPart = input.name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'VAR';
      const valPart = input.value.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'OPT';
      const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
      sku = `${(product as any).code}-${slugPart}-${valPart}-${suffix}`;
    }

    const variant = await ProductVariant.create({
      product: productId,
      name: input.name,
      value: input.value,
      priceAdjustment: Money.toDecimal128(input.priceAdjustment),
      price: Money.toDecimal128(variantPrice),
      currency: (product as any).currency ?? 'USD',
      status: input.status,
      sku,
      attributes: [{ name: input.name, value: input.value }],
    });

    return variant;
  }

  /** Update a variant */
  static async updateVariant(productId: string, variantId: string, input: UpdateVariantInput) {
    if (!mongoose.Types.ObjectId.isValid(productId)) throw new BadRequestError('Invalid product ID');
    if (!mongoose.Types.ObjectId.isValid(variantId)) throw new BadRequestError('Invalid variant ID');

    const product = await Product.findById(productId).lean();
    if (!product) throw new NotFoundError('Product not found');

    const variant = await ProductVariant.findOne({ _id: variantId, product: productId });
    if (!variant) throw new NotFoundError('Variant not found');

    const updateData: Record<string, any> = { ...input };

    if (input.sku && input.sku.toUpperCase() !== variant.sku) {
      const existingSku = await ProductVariant.findOne({ sku: input.sku.toUpperCase(), _id: { $ne: variantId } }).lean();
      if (existingSku) throw new ConflictError(`Variant with SKU "${input.sku}" already exists`);
      updateData.sku = input.sku.toUpperCase();
    }

    if (input.priceAdjustment !== undefined) {
      const variantPrice = ProductService.calculateVariantPrice(
        (product as any).salesPrice ?? 0,
        input.priceAdjustment
      );
      updateData.priceAdjustment = Money.toDecimal128(input.priceAdjustment);
      updateData.price = Money.toDecimal128(variantPrice);
    }

    if (input.name !== undefined || input.value !== undefined) {
      updateData.attributes = [
        {
          name: input.name ?? variant.name,
          value: input.value ?? variant.value ?? '',
        },
      ];
    }

    const updated = await ProductVariant.findByIdAndUpdate(
      variantId,
      { $set: updateData },
      { new: true, runValidators: true }
    );
    return updated;
  }

  /** Delete a variant */
  static async deleteVariant(productId: string, variantId: string) {
    if (!mongoose.Types.ObjectId.isValid(productId)) throw new BadRequestError('Invalid product ID');
    if (!mongoose.Types.ObjectId.isValid(variantId)) throw new BadRequestError('Invalid variant ID');
    const variant = await ProductVariant.findOne({ _id: variantId, product: productId });
    if (!variant) throw new NotFoundError('Variant not found');
    await ProductVariant.findByIdAndDelete(variantId);
    return true;
  }
}
