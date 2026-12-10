import { expect, test, type Page } from '@playwright/test';

/**
 * Each project uses its own customer, because coupons are single-use and the database
 * is shared across the run. Desktop covers GB/GBP with a whole-order coupon, mobile
 * covers IE/EUR with a category coupon and a product sold only in EUR.
 */
const scenarios = {
  desktop: {
    email: 'alice@example.com',
    products: ['Oak Desk', 'Bookshelf'],
    coupon: 'welcome10',
    // Desk 249.00 + shelf 89.99 = 338.99; −10% per line = −33.90; VAT 20% per line = 61.02
    total: '£366.11',
  },
  mobile: {
    email: 'sean@example.ie',
    products: ['27" Monitor', 'Cork Notice Board'],
    coupon: 'tech15',
    // Monitor 254.99 −15% (electronics only) = 216.74 + VAT 23% 49.85; board 19.99 + VAT 4.60
    total: '€291.18',
  },
} as const;

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.product').first()).toBeVisible();
}

const productCard = (page: Page, name: string) => page.locator('.product', { has: page.getByRole('heading', { name, exact: true }) });

async function applyCoupon(page: Page, code: string) {
  await page.getByLabel('Coupon code (optional)').fill(code);
  await page.getByRole('button', { name: 'Apply' }).click();
}

test('checkout, failed and successful payment, confirmation email, refund', async ({ page, request }, testInfo) => {
  const s = scenarios[testInfo.project.name as keyof typeof scenarios];
  const startedAt = Date.now();
  await signIn(page, s.email);

  for (const name of s.products) await productCard(page, name).getByRole('button', { name: 'Add' }).click();

  // An ineligible coupon is explained and dropped; the breakdown stays visible.
  await applyCoupon(page, 'NOPE');
  await expect(page.getByRole('alert')).toContainText('not valid for your account');
  await expect(page.locator('.checkout .totals')).toBeVisible();

  await applyCoupon(page, s.coupon);
  await expect(page.getByText(`Coupon ${s.coupon.toUpperCase()} applied`)).toBeVisible();
  const placeOrder = page.getByRole('button', { name: `Place order · ${s.total}` });
  await expect(placeOrder).toBeEnabled();
  await placeOrder.click();

  // Order page: open, with a countdown and the same total the customer agreed to.
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  const orderNumber = (await page.getByRole('heading', { level: 1 }).textContent())!.replace('Order #', '');
  await expect(page.getByText('Payment: Awaiting payment')).toBeVisible();
  await expect(page.locator('.countdown')).toBeVisible();
  await expect(page.locator('.order .totals .grand').last()).toHaveText(s.total);

  // A declined payment keeps the order open.
  await page.getByRole('button', { name: 'Simulate failed payment' }).click();
  await expect(page.getByText(/Last payment attempt was declined/)).toBeVisible();
  await expect(page.getByText('Payment: Awaiting payment')).toBeVisible();

  await page.getByRole('button', { name: `Pay ${s.total}` }).click();
  await expect(page.getByText('Payment: Paid')).toBeVisible();

  // The worker sends the email asynchronously; the page picks it up by polling.
  await expect(page.getByText('Confirmation email: sent')).toBeVisible({ timeout: 20_000 });
  const inbox = await request.get(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`subject:"Order #${orderNumber} confirmed"`)}`);
  const { messages } = (await inbox.json()) as { messages: Array<{ To: Array<{ Address: string }>; Created: string }> };
  expect(messages.some((m) => m.To[0].Address === s.email && Date.parse(m.Created) >= startedAt - 1_000)).toBe(true);

  // Refund is processed by the worker: refund_pending, then refunded.
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Request full refund' }).click();
  await expect(page.getByText('Payment: Refunded')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Refunded in full/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Pay|Cancel|refund/ })).toHaveCount(0);

  await page.getByRole('link', { name: 'My orders' }).first().click();
  await expect(page.locator('.order-row', { hasText: `#${orderNumber}` })).toContainText('Payment: Refunded');
});

test('an unpaid order expires on the server even with the browser closed', async ({ browser, request }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'server-side behaviour; one viewport is enough');
  const lampStock = async () => {
    const res = await request.get('/api/products?currency=GBP');
    const { items } = (await res.json()) as { items: Array<{ name: string; inStock: number }> };
    return items.find((p) => p.name === 'Desk Lamp')!.inStock;
  };
  const stockBefore = await lampStock();

  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, 'priya@example.com');
  await productCard(page, 'Desk Lamp').getByRole('button', { name: 'Add' }).click();
  await page.getByRole('button', { name: /Place order · / }).click();
  await expect(page.getByText('Payment: Awaiting payment')).toBeVisible();
  const orderUrl = page.url();
  expect(await lampStock()).toBe(stockBefore - 1); // reserved

  await context.close(); // nobody is watching the order any more

  // ORDER_EXPIRY_SECONDS is 20 in the E2E environment; the worker does the rest.
  await expect.poll(lampStock, { timeout: 45_000, intervals: [2_000] }).toBe(stockBefore);

  const reopened = await browser.newPage();
  await signIn(reopened, 'priya@example.com');
  await reopened.goto(orderUrl);
  await expect(reopened.getByText('Payment: Expired')).toBeVisible();
  await expect(reopened.getByRole('button', { name: /Pay/ })).toHaveCount(0);
});
