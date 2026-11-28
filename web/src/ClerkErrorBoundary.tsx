import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * Clerk can throw during provider initialisation (for example when the current
 * origin is not in the instance's allowed_origins). Without a boundary React
 * unmounts the whole tree and the user just sees a blank page.
 */
export default class ClerkErrorBoundary extends Component<
  { children: ReactNode },
  { error: string | null }
> {
  state = { error: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[clerk] initialisation failed", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="login-page">
        <div className="login-orb orb-one" /><div className="login-orb orb-two" />
        <div className="login-card">
          <div className="login-intro">
            <span className="login-eyebrow">SIGN-IN UNAVAILABLE</span>
            <h1>Sign-in could not start</h1>
            <p>
              The authentication service rejected this address. Add{" "}
              <code>{window.location.origin}</code> to Clerk's allowed origins,
              then reload this page.
            </p>
          </div>
          <p className="login-message">{this.state.error}</p>
          <button className="btn primary" style={{ marginTop: 16 }}
            onClick={() => window.location.reload()}>Reload page</button>
        </div>
      </div>
    );
  }
}
