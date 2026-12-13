import { z } from 'zod';

const BillingIntervalEnum = z
  .string({ error: 'Billing interval is required' })
  .transform((v) => v.trim().toLowerCase())
  .pipe(
    z.enum(['daily', 'weekly', 'monthly', 'yearly'], {
      error: 'Billing interval must be DAILY, WEEKLY, MONTHLY, or YEARLY',
    })
  );

const PlanProductItemSchema = z.object({
  product: z.string().min(1, 'Product ID is required'),
  variant: z.string().optional().nullable(),
  quantity: z.number().int().min(1, 'Product quantity must be at least 1').default(1),
  unitPriceOverride: z.number().min(0, 'Unit price override cannot be negative').optional(),
  isOptional: z.boolean().default(false),
  pricingType: z.enum(['flat_fee', 'per_unit', 'tiered', 'volume']).default('per_unit'),
  sortOrder: z.number().int().default(0),
});

const BasePlanObject = z.object({
  name: z.string().min(2, 'Plan name must be at least 2 characters').max(150),
  code: z
    .string()
    .min(1, 'Plan code is required')
    .max(50)
    .toUpperCase()
    .regex(/^[A-Z0-9_-]+$/, 'Code must only contain uppercase letters, numbers, underscores, and hyphens'),
  description: z.string().max(1000).optional(),
  billingInterval: BillingIntervalEnum,
  billingPrice: z.number({ error: 'Billing price is required' }).min(0, 'Billing price cannot be negative'),
  currency: z.string().length(3, 'Currency must be a 3-letter ISO code').toUpperCase().default('USD'),
  minimumQuantity: z.number().int().min(1, 'Minimum quantity must be at least 1').default(1),
  startDate: z.coerce.date({ error: 'Start date is required' }),
  endDate: z.coerce.date().optional().nullable(),
  trialPeriodDays: z.number().int().min(0, 'Trial period cannot be negative').default(0),
  setupFee: z.number().min(0, 'Setup fee cannot be negative').default(0),
  status: z.enum(['draft', 'active', 'archived']).default('active'),
  isPublic: z.boolean().default(true),
  taxRule: z.string().optional().nullable(),
  // Plan configuration options
  autoClose: z.boolean().default(true),
  allowEarlyClosure: z.boolean().default(false),
  allowPause: z.boolean().default(false),
  allowRenewal: z.boolean().default(true),
  // Associated products
  products: z.array(PlanProductItemSchema).optional().default([]),
});

// ─── Plan Validators ───────────────────────────────────────────────────────────

export const CreatePlanSchema = BasePlanObject.refine(
  (data) => {
    if (data.endDate && data.startDate) {
      return data.endDate >= data.startDate;
    }
    return true;
  },
  {
    message: 'End date must be on or after start date',
    path: ['endDate'],
  }
);

export const UpdatePlanSchema = BasePlanObject.partial()
  .extend({
    status: z.enum(['draft', 'active', 'archived']).optional(),
  })
  .refine(
    (data) => {
      if (data.endDate && data.startDate) {
        return data.endDate >= data.startDate;
      }
      return true;
    },
    {
      message: 'End date must be on or after start date',
      path: ['endDate'],
    }
  );

export const PlanQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  billingInterval: BillingIntervalEnum.optional(),
  isPublic: z.coerce.boolean().optional(),
  onlyAvailable: z.coerce.boolean().optional(),
  sortBy: z.enum(['name', 'code', 'billingPrice', 'billingInterval', 'createdAt']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export const PlanAvailabilityQuerySchema = z.object({
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1').optional(),
});

export type CreatePlanInput = z.infer<typeof CreatePlanSchema>;
export type UpdatePlanInput = z.infer<typeof UpdatePlanSchema>;
export type PlanQueryInput = z.infer<typeof PlanQuerySchema>;
