import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ApiError, api, errorMessage } from '../api';
import { Breakdown } from '../components/Breakdown';
import { money } from '../format';
import { useSession } from '../session';
import type { Customer, OrderRequest, Product } from '../types';

const MAX_QTY = 100;
const COUPON_ERRORS = ['COUPON_NOT_FOUND', 'COUPON_EXPIRED', 'COUPON_UNAVAILABLE', 'COUPON_NOT_APPLICABLE'];

export function ShopPage({ customer }: { customer: Customer }) {
  const { cart, setQuantity, clearCart } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [couponInput, setCouponInput] = useState('');
  const [coupon, setCoupon] = useState<string | null>(null);
  const [couponNotice, setCouponNotice] = useState<string | null>(null);

  const products = useQuery({
    queryKey: ['products', customer.orderCurrency],
    queryFn: () => api.products(customer.orderCurrency),
  });

  const request: OrderRequest = useMemo(
    () => ({
      email: customer.email,
      items: Object.entries(cart).map(([productId, quantity]) => ({ productId, quantity })),
      couponCode: coupon,
    }),
    [customer.email, cart, coupon],
  );
  const hasItems = request.items.length > 0;

  // Server-side pricing: the preview is computed by the same code that creates the order.
  const quote = useQuery({
    queryKey: ['quote', request],
    queryFn: () => api.quote(request),
    enabled: hasItems,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const quoteError = quote.error instanceof ApiError ? quote.error : null;
  const couponError = quoteError && COUPON_ERRORS.includes(quoteError.code) ? quoteError : null;

  // An ineligible coupon (typed now, or no longer applicable after a cart change) is dropped
  // with an explanation, so the customer still sees the breakdown without it.
  useEffect(() => {
    if (couponError) {
      setCouponNotice(`${coupon}: ${errorMessage(couponError)}`);
      setCoupon(null);
    }
  }, [couponError, coupon]);

  // One idempotency key per distinct order request: a double click or a retry after a
  // network error cannot create two orders; changing the cart starts a new key.
  const keyRef = useRef<{ request: string; key: string } | null>(null);
  const idempotencyKey = () => {
    const fingerprint = JSON.stringify(request);
    if (keyRef.current?.request !== fingerprint) keyRef.current = { request: fingerprint, key: crypto.randomUUID() };
    return keyRef.current.key;
  };

  const placeOrder = useMutation({
    mutationFn: () => api.createOrder(request, idempotencyKey()),
    onSuccess: (order) => {
      clearCart();
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      navigate(`/orders/${order.id}`);
    },
    onError: () => queryClient.invalidateQueries({ queryKey: ['products'] }),
  });

  const applyCoupon = (e: FormEvent) => {
    e.preventDefault();
    setCouponNotice(null);
    setCoupon(couponInput.trim().toUpperCase() || null);
  };
  const removeCoupon = () => {
    setCoupon(null);
    setCouponInput('');
  };

  return (
    <div className="shop">
      <section>
        <h1>Products</h1>
        <p className="muted small">
          Prices in {customer.orderCurrency}, excluding VAT. Delivery to {customer.deliveryCountry}.
        </p>
        {products.isPending && <p className="muted">Loading products…</p>}
        {products.isError && <p className="alert error">{errorMessage(products.error)}</p>}
        <ul className="products">
          {products.data?.items.map((p) => (
            <ProductCard key={p.id} product={p} quantity={cart[p.id] ?? 0} onChange={(q) => setQuantity(p.id, q)} />
          ))}
        </ul>
      </section>

      <aside className="card checkout" id="checkout">
        <h2>Your order</h2>
        {!hasItems && <p className="muted">Your basket is empty. Add products to see the price breakdown.</p>}

        {hasItems && (
          <>
            {quote.data && <Breakdown quote={quote.data} />}
            {quote.isFetching && !quote.data && <p className="muted">Calculating…</p>}
            {quoteError && !couponError && <p className="alert error" role="alert">{errorMessage(quoteError)}</p>}

            {coupon ? (
              <p className="coupon-applied">
                Coupon <strong>{coupon}</strong> applied{' '}
                <button className="link" onClick={removeCoupon}>Remove</button>
              </p>
            ) : (
              <form className="coupon" onSubmit={applyCoupon}>
                <label className="field">
                  <span>Coupon code (optional)</span>
                  <div className="row">
                    <input value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder="e.g. WELCOME10" />
                    <button type="submit" disabled={!couponInput.trim()}>Apply</button>
                  </div>
                </label>
                {couponNotice && <p className="alert error" role="alert">{couponNotice}</p>}
              </form>
            )}

            {placeOrder.isError && <p className="alert error" role="alert">{errorMessage(placeOrder.error)}</p>}
            <button
              className="primary block"
              disabled={!quote.data || !!quoteError || !!coupon !== !!quote.data.coupon || quote.isFetching || placeOrder.isPending}
              onClick={() => placeOrder.mutate()}
            >
              {placeOrder.isPending ? 'Placing order…' : quote.data ? `Place order · ${money(quote.data.totals.totalMinor, quote.data.currency)}` : 'Place order'}
            </button>
            <p className="muted small">Stock is reserved for 10 minutes while you pay.</p>
          </>
        )}
      </aside>

      {hasItems && quote.data && (
        <BasketBar
          itemCount={request.items.reduce((n, i) => n + i.quantity, 0)}
          total={money(quote.data.totals.totalMinor, quote.data.currency)}
        />
      )}
    </div>
  );
}

function BasketBar({ itemCount, total }: { itemCount: number; total: string }) {
  return (
    <a href="#checkout" className="basket-bar">
      <span>{itemCount} {itemCount === 1 ? 'item' : 'items'} · {total}</span>
      <strong>Review order ↓</strong>
    </a>
  );
}

function ProductCard({ product: p, quantity, onChange }: { product: Product; quantity: number; onChange: (q: number) => void }) {
  const unavailable = p.unitPriceMinor === null;
  const soldOut = p.inStock === 0 && !p.allowBackorder;
  const max = p.allowBackorder ? MAX_QTY : Math.min(p.inStock, MAX_QTY);
  const backorder = p.allowBackorder && quantity > p.inStock;

  let stock: { text: string; tone: string };
  if (unavailable) stock = { text: `Not sold in ${p.currency}`, tone: 'muted' };
  else if (soldOut) stock = { text: 'Sold out', tone: 'muted' };
  else if (p.inStock === 0) stock = { text: 'Out of stock · available on backorder', tone: 'warn' };
  else if (p.inStock <= 5) stock = { text: `Only ${p.inStock} left`, tone: 'warn' };
  else stock = { text: 'In stock', tone: 'ok' };

  return (
    <li className={`card product ${unavailable || soldOut ? 'disabled' : ''}`}>
      <div className="product-head">
        <h3>{p.name}</h3>
        {p.category && <span className="tag">{p.category}</span>}
      </div>
      <p className="muted small">{p.shortDescription}</p>
      <p className={`stock ${stock.tone}`}>{stock.text}</p>
      <div className="product-foot">
        <span className="price">{unavailable ? '—' : money(p.unitPriceMinor!, p.currency)}</span>
        {!(unavailable || soldOut) &&
          (quantity === 0 ? (
            <button onClick={() => onChange(1)}>Add</button>
          ) : (
            <span className="stepper" aria-label={`Quantity of ${p.name}`}>
              <button onClick={() => onChange(quantity - 1)} aria-label="Decrease">−</button>
              <output>{quantity}</output>
              <button onClick={() => onChange(quantity + 1)} disabled={quantity >= max} aria-label="Increase">+</button>
            </span>
          ))}
      </div>
      {backorder && <p className="stock warn small">{quantity - Math.max(p.inStock, 0)} on backorder</p>}
    </li>
  );
}
