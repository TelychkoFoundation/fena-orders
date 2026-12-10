import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, errorMessage } from '../api';
import { StatusBadges } from '../components/StatusBadges';
import { dateTime, money } from '../format';
import type { Customer } from '../types';

export function OrdersPage({ customer }: { customer: Customer }) {
  const orders = useInfiniteQuery({
    queryKey: ['orders', customer.email],
    queryFn: ({ pageParam }) => api.listOrders(customer.email, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Statuses change in the background (expiry, refunds), keep the list fresh.
    refetchInterval: 10_000,
  });
  const items = orders.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section>
      <h1>My orders</h1>
      {orders.isPending && <p className="muted">Loading…</p>}
      {orders.isError && <p className="alert error">{errorMessage(orders.error)}</p>}
      {orders.isSuccess && items.length === 0 && (
        <p className="muted">No orders yet. <Link to="/">Start shopping</Link>.</p>
      )}
      <ul className="order-list">
        {items.map((o) => (
          <li key={o.id}>
            <Link to={`/orders/${o.id}`} className="card order-row">
              <span className="order-no">#{o.number}</span>
              <span className="muted small">{dateTime(o.createdAt)} · {o.lineCount} {o.lineCount === 1 ? 'product' : 'products'}</span>
              <StatusBadges status={o.status} />
              <span className="price">{money(o.totalMinor, o.currency)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {orders.hasNextPage && (
        <button onClick={() => orders.fetchNextPage()} disabled={orders.isFetchingNextPage}>
          {orders.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
