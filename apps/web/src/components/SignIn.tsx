import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '../api';
import { useSession } from '../session';

/** Identifies the customer by email. Authentication is out of scope for this module. */
export function SignIn() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const lookup = useMutation({ mutationFn: api.lookupCustomer, onSuccess: signIn });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    lookup.mutate(email);
  };

  return (
    <section className="card narrow">
      <h1>Welcome</h1>
      <p className="muted">Enter your email to see prices in your currency and your orders.</p>
      <form onSubmit={submit} className="stack">
        <label className="field">
          <span>Email</span>
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="alice@example.com" />
        </label>
        {lookup.isError && <p className="alert error" role="alert">{errorMessage(lookup.error)}</p>}
        <button className="primary" disabled={lookup.isPending}>{lookup.isPending ? 'Checking…' : 'Continue'}</button>
      </form>
      <p className="muted small">Demo customers: alice@example.com (GB), sean@example.ie (IE), priya@example.com (GB), liam@example.ie (IE).</p>
    </section>
  );
}
