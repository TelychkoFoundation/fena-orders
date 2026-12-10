import { statusView } from '../format';
import type { OrderStatus } from '../types';

export function StatusBadges({ status }: { status: OrderStatus }) {
  const v = statusView[status];
  return (
    <span className="badges">
      <span className={`badge ${v.tone}`} title="Order status">Order: {v.order}</span>
      <span className={`badge ${v.tone}`} title="Payment status">Payment: {v.payment}</span>
    </span>
  );
}
