import { BrowserRouter, Link, NavLink, Route, Routes } from 'react-router';
import { SignIn } from './components/SignIn';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { ShopPage } from './pages/ShopPage';
import { useSession } from './session';

export function App() {
  const { customer, signOut } = useSession();

  return (
    <BrowserRouter>
      <header className="topbar">
        <Link to="/" className="brand">Fena Shop</Link>
        {customer && (
          <nav>
            <NavLink to="/" end>Shop</NavLink>
            <NavLink to="/orders">My orders</NavLink>
            <span className="who" title={customer.email}>{customer.name}</span>
            <button className="link" onClick={signOut}>Switch</button>
          </nav>
        )}
      </header>
      <main className="container">
        {!customer ? (
          <SignIn />
        ) : (
          <Routes>
            <Route path="/" element={<ShopPage customer={customer} />} />
            <Route path="/orders" element={<OrdersPage customer={customer} />} />
            <Route path="/orders/:id" element={<OrderPage />} />
            <Route path="*" element={<p>Page not found. <Link to="/">Go to shop</Link></p>} />
          </Routes>
        )}
      </main>
    </BrowserRouter>
  );
}
