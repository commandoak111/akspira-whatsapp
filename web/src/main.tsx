import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

/**
 * Last-resort error boundary: a render crash must show a recoverable
 * message, never a blank white page. No error detail/stack is shown to
 * the user (it could carry tenant data); reload is the way out, and the
 * session in localStorage survives it.
 */
class ErrorBoundary extends React.Component<
  { children: React.ReactNode }, { crashed: boolean }
> {
  state = { crashed: false };
  static getDerivedStateFromError() { return { crashed: true }; }
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <main className="login">
        <h1>Something went wrong</h1>
        <p>The page hit an unexpected problem. Your login and data are safe —
          reload to continue. If it keeps happening, tell Akspira support
          which screen you were on.</p>
        <button type="button" onClick={() => window.location.reload()}>Reload</button>
      </main>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><ErrorBoundary><App /></ErrorBoundary></React.StrictMode>,
);
