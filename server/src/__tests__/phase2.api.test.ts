/**
 * Phase 2 – REST API Integration Tests
 * Covers: Authorization middleware (401/403), Zod validation (400),
 * Decimal128 JSON serialization, Product & Variant CRUD,
 * Plan CRUD & availability guards, and Tax CRUD & calculation endpoint.
 */
import http from 'http';
import bcrypt from 'bcryptjs';
import app from '../app';
import { connect, clearDatabase, closeDatabase } from './helpers/db';
import { User } from '../models/user.model';
import { generateTokens } from '../utils/token';

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  await connect();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });
});

afterEach(async () => {
  await clearDatabase();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeDatabase();
});

async function createUserAndToken(role: 'admin' | 'staff' | 'customer', suffix: string) {
  const passwordHash = await bcrypt.hash('Password123!', 10);
  const user = await User.create({
    name: `${role} user ${suffix}`,
    email: `${role}-${suffix}@test.local`,
    passwordHash,
    role,
    status: 'active',
  });
  return generateTokens(user).accessToken;
}

async function apiRequest(
  path: string,
  options: { method?: string; token?: string; body?: any } = {}
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

describe('Phase 2 API — Authorization & Unauthorized Modifications', () => {
  it('blocks unauthenticated access with 401', async () => {
    const prodList = await apiRequest('/products');
    const planCreate = await apiRequest('/plans', { method: 'POST', body: {} });
    const taxCreate = await apiRequest('/taxes', { method: 'POST', body: {} });

    expect(prodList.status).toBe(401);
    expect(planCreate.status).toBe(401);
    expect(taxCreate.status).toBe(401);
  });

  it('prevents customer and staff from modifying products, variants, plans, and tax rules (403)', async () => {
    const adminToken = await createUserAndToken('admin', '1');
    const staffToken = await createUserAndToken('staff', '1');
    const customerToken = await createUserAndToken('customer', '1');

    // Seed one product, plan, tax rule as admin
    const prodRes = await apiRequest('/products', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Core Platform',
        code: 'CORE-1',
        category: 'Software',
        type: 'Software',
        salesPrice: 1000,
      },
    });
    expect(prodRes.status).toBe(201);
    const productId = prodRes.json.data._id;

    const planRes = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Starter Monthly',
        code: 'START-M',
        billingInterval: 'MONTHLY',
        billingPrice: 99,
        startDate: '2024-01-01',
      },
    });
    expect(planRes.status).toBe(201);
    const planId = planRes.json.data._id;

    const taxRes = await apiRequest('/taxes', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'GST 18%',
        code: 'GST-18',
        taxType: 'gst',
        rate: 18,
        country: 'IN',
      },
    });
    expect(taxRes.status).toBe(201);
    const taxId = taxRes.json.data._id;

    for (const nonAdminToken of [staffToken, customerToken]) {
      // Products & Variants
      expect((await apiRequest('/products', { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/products/${productId}`, { method: 'PUT', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/products/${productId}/archive`, { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/products/${productId}`, { method: 'DELETE', token: nonAdminToken })).status).toBe(403);
      expect((await apiRequest(`/products/${productId}/variants`, { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);

      // Plans
      expect((await apiRequest('/plans', { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/plans/${planId}`, { method: 'PUT', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/plans/${planId}/archive`, { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/plans/${planId}`, { method: 'DELETE', token: nonAdminToken })).status).toBe(403);

      // Taxes
      expect((await apiRequest('/taxes', { method: 'POST', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/taxes/${taxId}`, { method: 'PUT', token: nonAdminToken, body: {} })).status).toBe(403);
      expect((await apiRequest(`/taxes/${taxId}/status`, { method: 'PATCH', token: nonAdminToken, body: { status: 'inactive' } })).status).toBe(403);
    }

    // Staff & Customer CAN read catalogs, and Staff CAN calculate taxes
    expect((await apiRequest('/products', { token: customerToken })).status).toBe(200);
    expect((await apiRequest('/plans', { token: customerToken })).status).toBe(200);
    expect((await apiRequest('/taxes', { token: staffToken })).status).toBe(200);
    expect((await apiRequest('/taxes/calculate', {
      method: 'POST',
      token: staffToken,
      body: { amount: 100, taxRuleId: taxId, quantity: 1 },
    })).status).toBe(200);
    expect((await apiRequest('/taxes/calculate', {
      method: 'POST',
      token: customerToken,
      body: { amount: 100, taxRuleId: taxId, quantity: 1 },
    })).status).toBe(403);
  });
});

describe('Phase 2 API — Products, Variants, Plans & Taxes End-to-End', () => {
  it('handles product CRUD, Odoo variant decimal calculation, and Decimal128 string serialization', async () => {
    const adminToken = await createUserAndToken('admin', 'p');

    // Invalid negative salesPrice -> 400 validation error
    const badPrice = await apiRequest('/products', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Bad', code: 'BAD-1', category: 'Sw', type: 'Software', salesPrice: -50 },
    });
    expect(badPrice.status).toBe(400);
    expect(badPrice.json.success).toBe(false);

    // Base software = 1000, Odoo brand adds 560 -> 1560.00
    const created = await apiRequest('/products', {
      method: 'POST',
      token: adminToken,
      body: { name: 'ERP Software', code: 'ERP-1000', category: 'ERP', type: 'Software', salesPrice: 1000, costPrice: 400, notes: 'Base SKU' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.data._id;

    const varRes = await apiRequest(`/products/${productId}/variants`, {
      method: 'POST',
      token: adminToken,
      body: { name: 'Brand', value: 'Odoo', priceAdjustment: 560, status: 'active' },
    });
    expect(varRes.status).toBe(201);
    expect(varRes.json.data.price).toBe('1560.00');

    // Verify list & getById return clean decimal strings (not {$numberDecimal})
    const listRes = await apiRequest('/products?search=ERP', { token: adminToken });
    expect(listRes.status).toBe(200);
    expect(typeof listRes.json.data[0].salesPrice).toBe('string');
    expect(listRes.json.data[0].salesPrice).toBe('1000.00');

    const getRes = await apiRequest(`/products/${productId}`, { token: adminToken });
    expect(getRes.status).toBe(200);
    expect(getRes.json.data.variants[0].price).toBe('1560.00');
  });

  it('validates plan billing intervals, minimum quantities, dates, and availability endpoint', async () => {
    const adminToken = await createUserAndToken('admin', 'pl');

    // Invalid billing interval
    const badInterval = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Bad Interval',
        code: 'BAD-INT',
        billingInterval: 'HOURLY',
        billingPrice: 50,
        startDate: '2024-01-01',
      },
    });
    expect(badInterval.status).toBe(400);

    // Invalid minimum quantity (0)
    const badQty = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Bad Qty',
        code: 'BAD-QTY',
        billingInterval: 'MONTHLY',
        billingPrice: 50,
        minimumQuantity: 0,
        startDate: '2024-01-01',
      },
    });
    expect(badQty.status).toBe(400);

    // Invalid endDate < startDate
    const badDates = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Bad Dates',
        code: 'BAD-DATE',
        billingInterval: 'YEARLY',
        billingPrice: 100,
        startDate: '2026-06-01',
        endDate: '2026-01-01',
      },
    });
    expect(badDates.status).toBe(400);

    // Valid active plan with minimumQuantity = 5
    const activePlan = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Team Plan',
        code: 'TEAM-5',
        billingInterval: 'MONTHLY',
        billingPrice: 150,
        minimumQuantity: 5,
        startDate: '2024-01-01',
        endDate: '2099-12-31',
      },
    });
    expect(activePlan.status).toBe(201);
    const activeId = activePlan.json.data._id;

    // Below minimum quantity check
    const availLow = await apiRequest(`/plans/${activeId}/available?quantity=2`, { token: adminToken });
    expect(availLow.status).toBe(200);
    expect(availLow.json.data.available).toBe(false);

    const availOk = await apiRequest(`/plans/${activeId}/available?quantity=5`, { token: adminToken });
    expect(availOk.status).toBe(200);
    expect(availOk.json.data.available).toBe(true);

    // Expired plan check
    const expiredPlan = await apiRequest('/plans', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Old Plan',
        code: 'OLD-PLAN',
        billingInterval: 'DAILY',
        billingPrice: 10,
        startDate: '2020-01-01',
        endDate: '2021-01-01',
      },
    });
    expect(expiredPlan.status).toBe(201);
    const availExp = await apiRequest(`/plans/${expiredPlan.json.data._id}/available`, { token: adminToken });
    expect(availExp.json.data.available).toBe(false);
    expect(availExp.json.data.reason).toMatch(/expired/i);
  });

  it('validates tax rules and performs precise backend tax calculation', async () => {
    const adminToken = await createUserAndToken('admin', 'tx');

    // Invalid tax rate (> 100)
    const badRate = await apiRequest('/taxes', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Bad Tax', code: 'BAD-TAX', taxType: 'vat', rate: 150, country: 'GB' },
    });
    expect(badRate.status).toBe(400);

    const created = await apiRequest('/taxes', {
      method: 'POST',
      token: adminToken,
      body: { name: 'VAT 20%', code: 'GB-VAT-20', taxType: 'vat', rate: 20, country: 'GB' },
    });
    expect(created.status).toBe(201);
    const taxId = created.json.data._id;

    const calc = await apiRequest('/taxes/calculate', {
      method: 'POST',
      token: adminToken,
      body: { amount: 99.99, taxRuleId: taxId, quantity: 2 },
    });
    expect(calc.status).toBe(200);
    expect(calc.json.data.baseAmount).toBe('199.98');
    expect(calc.json.data.taxAmount).toBe('40.00');
    expect(calc.json.data.totalAmount).toBe('239.98');

    // Deactivate rule -> calculate should return 400
    await apiRequest(`/taxes/${taxId}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'inactive' },
    });
    const calcInactive = await apiRequest('/taxes/calculate', {
      method: 'POST',
      token: adminToken,
      body: { amount: 100, taxRuleId: taxId, quantity: 1 },
    });
    expect(calcInactive.status).toBe(400);
  });
});

