import { useEffect, useState } from "react";
import { SignInButton } from "@clerk/react";
import { api, post, setToken, type AuthUser } from "./api";
import { Busy } from "./Skeleton";
import { SrCredit } from "./brand";

interface Providers { password: boolean; microsoft: boolean; google: boolean; clerk: boolean }

/**
 * Clerk-first login. The email/password form lives on its own route
 * (/local-login) which does not mount Clerk, so Clerk's sign-in modal can
 * never cover it — important for users on other devices.
 */
/**
 * The HTTPS address of this same page. The API's plain-HTTP port 4000 has its
 * secure twin on 4443 (HTTPS_PORT); suggesting https://host:4000 led to
 * "This page isn't working". The Vite dev port (5173) is already HTTPS.
 */
function secureUrl(): string {
  const { hostname, port, pathname } = window.location;
  const securePort = port === "4000" ? "4443" : port;
  return `https://${hostname}${securePort ? `:${securePort}` : ""}${pathname}`;
}

export default function Login({
  onSignedIn, clerkEnabled = false,
}: { onSignedIn?: (u: AuthUser) => void; clerkEnabled?: boolean }) {
  const [providers, setProviders] = useState<Providers>({
    password: false, microsoft: false, google: false, clerk: false,
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Providers>("/auth/providers").then(setProviders).catch(() => undefined);
    const params = new URLSearchParams(window.location.search);
    const code = params.get("authCode");
    const err = params.get("authError");
    if (err) setMessage(decodeURIComponent(err));
    if (code || err) window.history.replaceState({}, "", window.location.pathname);
    if (code) {
      // The OAuth callback hands over a one-time code, never the token itself.
      post<{ token: string; user: AuthUser; isNew: boolean }>("/auth/exchange", { code })
        .then((parsed) => {
          setToken(parsed.token);
          onSignedIn?.(parsed.user);
          setMessage(parsed.isNew ? "Account created — awaiting super admin approval." : null);
        })
        .catch((e) => setMessage(e instanceof Error ? e.message : "Could not complete sign-in."));
    }
  }, [onSignedIn]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await post<{ token: string; user: AuthUser }>("/auth/login", { email, password });
      setToken(res.token);
      onSignedIn?.(res.user);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-orb orb-one" /><div className="login-orb orb-two" />
      <div className="login-card">
        <div className="login-brand">
          <div className="brand-mark">CR</div>
          <div><strong>Current RMS</strong><small>Monitoring &amp; Operations</small></div>
        </div>

        <div className="login-intro">
          <span className="login-eyebrow">{clerkEnabled ? "SECURE WORKSPACE" : "LOCAL SIGN IN"}</span>
          <h1>Welcome back</h1>
          <p>
            {clerkEnabled
              ? "Sign in to review your jobs, products and monitoring rules."
              : "Use the account created by your administrator."}
          </p>
        </div>

        {!window.isSecureContext && window.location.hostname !== "localhost" && (
          <p className="error-box">
            Sign-in needs a secure connection. Open{" "}
            <a href={secureUrl()}>{secureUrl()}</a> and accept the local certificate once.
          </p>
        )}
        <p className="muted cert-hint">
          Browser says "not secure"? <a href="/api/office-ca.crt" download>Install the office certificate</a> once
          on this device (ask your administrator how).
        </p>

        {clerkEnabled ? (
          <div className="clerk-signin">
            <SignInButton mode="modal">
              <button className="btn primary clerk-btn">
                <span>Continue with Clerk</span><span className="arrow">→</span>
              </button>
            </SignInButton>
            <p className="login-trust">Google · Microsoft · Email · Passkeys</p>
            {providers.password && (
              <>
                <div className="login-divider"><span>or</span></div>
                {/* Full navigation to a Clerk-free route closes any open modal. */}
                <a className="link-btn" href="/local-login">Sign in with email and password</a>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={submit} className="login-form">
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                required placeholder="name@company.com" autoComplete="username" />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                required autoComplete="current-password" />
            </label>
            <button className="btn primary" type="submit" disabled={busy}>
              <Busy busy={busy} busyLabel="Signing in…">Sign in</Busy>
            </button>
          </form>
        )}

        {message && <p className="login-message">{message}</p>}
        <p className="login-foot">Read-only dashboard · your data stays local · <SrCredit prefix="by" /></p>
      </div>
    </div>
  );
}
