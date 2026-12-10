import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Customer } from './types';

/**
 * "Signed-in" customer. There is no authentication in scope: the customer is identified by
 * email only (see DECISIONS.md). Persisted so a refresh keeps the session and the cart.
 */
interface Session {
  customer: Customer | null;
  signIn: (c: Customer) => void;
  signOut: () => void;
  cart: Record<string, number>;
  setQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
}

const SessionContext = createContext<Session | null>(null);
const STORAGE_KEY = 'fena.session';

function load(): { customer: Customer | null; cart: Record<string, number> } {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '') ?? { customer: null, cart: {} };
  } catch {
    return { customer: null, cart: {} };
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(load);

  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(state)), [state]);

  const signIn = useCallback((customer: Customer) => setState({ customer, cart: {} }), []);
  const signOut = useCallback(() => setState({ customer: null, cart: {} }), []);
  const clearCart = useCallback(() => setState((s) => ({ ...s, cart: {} })), []);
  const setQuantity = useCallback(
    (productId: string, quantity: number) =>
      setState((s) => {
        const cart = { ...s.cart };
        if (quantity > 0) cart[productId] = quantity;
        else delete cart[productId];
        return { ...s, cart };
      }),
    [],
  );

  return (
    <SessionContext.Provider value={{ ...state, signIn, signOut, setQuantity, clearCart }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}
