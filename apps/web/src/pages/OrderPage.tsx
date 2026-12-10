import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, errorMessage } from '../api';
import { Breakdown } from '../components/Breakdown';
import { Countdown } from '../components/Countdown';
import { StatusBadges } from '../components/StatusBadges';
import { dateTime, money } from '../format';
import type { Order } from '../types';

/** Poll only while something is expected to change on the server. */
function pollInterval(order: Order | undefined): number | false {
  if (!order) return false;
  if (order.status === 'refund_pending') return 1_000;
  if (order.status === 'paid' && order.confirmationEmail?.status === 'pending') return 1_500;
  if (order.status === 'awaiting_payment') return 5_000;
  return false;
}

export function OrderPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => api.order(id),
    refetchInterval: (q) => pollInterval(q.state.data),
  });

  const setOrder = (o: Order) => {
    queryClient.setQueryData(['order', id], o);
    queryClient.invalidateQueries({ queryKey: ['orders'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['order', id] });

  // A fresh key per click; buttons are disabled while a request is in flight.
  const pay = useMutation({
    mutationFn: (outcome: 'success' | 'failure') => api.pay(id, outcome, crypto.randomUUID()),
    onSuccess: (r) => setOrder(r.order),
    onError: refresh,
  });
  const cancel = useMutation({ mutationFn: () => api.cancel(id), onSuccess: setOrder, onError: refresh });
  const refund = useMutation({ mutationFn: () => api.refund(id, crypto.randomUUID()), onSuccess: setOrder, onError: refresh });
  // Give the worker a moment to expire the order, then show the new status.
  const onElapsed = useCallback(() => {
    setTimeout(() => queryClient.invalidateQueries({ queryKey: ['order', id] }), 1_500);
  }, [queryClient, id]);

  if (order.isPending) return <p className="muted">Loading order…</p>;
  if (order.isError) return <p className="alert error">{errorMessage(order.error)} <Link to="/orders">Back to orders</Link></p>;

  const o = order.data;
  const busy = pay.isPending || cancel.isPending || refund.isPending;
  const actionError = pay.error ?? cancel.error ?? refund.error;
  const lastAttempt = o.paymentAttempts[0];
  const can = (a: Order['availableActions'][number]) => o.availableActions.includes(a);

  return (
    <div className="order">
      <p><Link to="/orders">← My orders</Link></p>
      <header className="order-header">
        <h1>Order #{o.number}</h1>
        <StatusBadges status={o.status} />
      </header>
      <p className="muted small">Placed {dateTime(o.createdAt)} · {o.customerEmail}</p>

      <section className="card">
        <StatusMessage order={o} onElapsed={onElapsed} />
        {o.status === 'awaiting_payment' && lastAttempt?.outcome === 'failed' && (
          <p className="alert error">Last payment attempt was declined ({lastAttempt.failureReason}). You can try again.</p>
        )}
        {actionError && <p className="alert error" role="alert">{errorMessage(actionError)}</p>}

        {o.availableActions.length > 0 && (
          <div className="actions">
            {can('pay') && (
              <>
                <button className="primary" disabled={busy} onClick={() => pay.mutate('success')}>
                  {pay.isPending && pay.variables === 'success' ? 'Paying…' : `Pay ${money(o.totals.totalMinor, o.currency)}`}
                </button>
                <button disabled={busy} onClick={() => pay.mutate('failure')} title="Simulates a declined card">
                  Simulate failed payment
                </button>
              </>
            )}
            {can('cancel') && (
              <button className="danger" disabled={busy} onClick={() => confirm('Cancel this order?') && cancel.mutate()}>
                Cancel order
              </button>
            )}
            {can('refund') && (
              <button className="danger" disabled={busy} onClick={() => confirm('Request a full refund?') && refund.mutate()}>
                {refund.isPending ? 'Requesting…' : 'Request full refund'}
              </button>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <h2>Summary</h2>
        <Breakdown quote={o} />
      </section>

      <section className="card">
        <h2>History</h2>
        <ul className="timeline">
          <li>{dateTime(o.createdAt)} — Order placed</li>
          {[...o.paymentAttempts].reverse().map((a) => (
            <li key={a.id}>
              {dateTime(a.createdAt)} — Payment {a.outcome === 'succeeded' ? 'succeeded' : `declined (${a.failureReason})`} · {money(a.amountMinor, o.currency)}
            </li>
          ))}
          {o.cancelledAt && <li>{dateTime(o.cancelledAt)} — Cancelled</li>}
          {o.expiredAt && <li>{dateTime(o.expiredAt)} — Expired (not paid in time)</li>}
          {o.refundRequestedAt && <li>{dateTime(o.refundRequestedAt)} — Refund requested</li>}
          {o.refundedAt && <li>{dateTime(o.refundedAt)} — Refunded</li>}
        </ul>
        {o.confirmationEmail && (
          <p className="muted small">
            Confirmation email: {o.confirmationEmail.status === 'sent' ? 'sent' : o.confirmationEmail.status === 'pending' ? 'sending…' : 'delivery failed, our team will resend it'}
          </p>
        )}
      </section>
    </div>
  );
}

function StatusMessage({ order: o, onElapsed }: { order: Order; onElapsed: () => void }) {
  switch (o.status) {
    case 'awaiting_payment':
      return <p>Please pay within <Countdown until={o.expiresAt} onElapsed={onElapsed} />. Items are reserved until then.</p>;
    case 'paid':
      return (
        <p>
          Thank you! Payment received {o.paidAt && dateTime(o.paidAt)}.
          {o.refundableUntil && (o.availableActions.includes('refund')
            ? ` You can request a refund until ${dateTime(o.refundableUntil)}.`
            : ' The refund period has ended.')}
        </p>
      );
    case 'expired':
      return <p>This order expired because it was not paid within 10 minutes. Reserved items were released.</p>;
    case 'cancelled':
      return <p>This order was cancelled. Reserved items were released.</p>;
    case 'refund_pending':
      return <p>Your refund is being processed…</p>;
    case 'refunded':
      return <p>Refunded in full {o.refundedAt && dateTime(o.refundedAt)}.</p>;
  }
}
