import { useEffect, useState } from 'react';

/** Time left to pay. Display only: expiry itself is enforced by the server. */
export function Countdown({ until, onElapsed }: { until: string; onElapsed?: () => void }) {
  const target = new Date(until).getTime();
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const left = Math.max(0, Math.round((target - now) / 1000));
  useEffect(() => {
    if (left === 0) onElapsed?.();
  }, [left, onElapsed]);

  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');
  return (
    <span className={`countdown ${left < 60 ? 'urgent' : ''}`} aria-live="off">
      {left > 0 ? `${mm}:${ss}` : 'expiring…'}
    </span>
  );
}
