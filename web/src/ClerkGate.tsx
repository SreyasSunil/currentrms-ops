import { useEffect, useState } from "react";
import { useAuth, SignInButton } from "@clerk/react";
import App from "./App";
import Login from "./Login";
import { getToken, setToken, setTokenProvider, type AuthUser } from "./api";
import { markAppReady } from "./experience/bootSignal";
import { Spinner } from "./Skeleton";

/**
 * Bridge between Clerk's session and our local API.
 *
 * Clerk owns authentication; the backend verifies its session token and maps
 * the person onto a local user. Approval status and roles stay local.
 * The local super-admin sign-in is supported alongside Clerk, so both paths
 * must render the app after a successful login.
 */
export default function ClerkGate() {
  const { isLoaded, isSignedIn, getToken: getClerkToken, signOut } = useAuth();
  // A non-JWT token means the local super admin signed in previously.
  const [localSession, setLocalSession] = useState(() => {
    const token = getToken();
    return Boolean(token && token.split(".").length !== 3);
  });
  const [tokenReady, setTokenReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("reset") === "1") {
      setToken(null);
      setLocalSession(false);
      setTokenReady(false);
      setTokenProvider(null);
      void signOut();
      window.location.hash = "";
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    if (!isLoaded) return;
    setError(null);
    if (!isSignedIn) {
      setTokenProvider(null);
      setTokenReady(false);
      return;
    }
    setLocalSession(false);
    let active = true;
    getClerkToken()
      .then((token) => {
        if (!active) return;
        if (!token) { setToken(null); setTokenReady(false); return; }
        setToken(token);
        // Every API call now asks Clerk for a current token (auto-refreshed).
        setTokenProvider((opts) => getClerkToken(opts));
        setTokenReady(true);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setToken(null);
        setTokenReady(false);
        setError(err instanceof Error ? err.message : "Could not complete sign in.");
      });
    return () => { active = false; };
  }, [isLoaded, isSignedIn, getClerkToken, signOut]);

  // Signed out (or sign-in failed): the login screen is what shows, so the boot
  // splash can finish. When signed in, <App/> sends this after its own check.
  useEffect(() => {
    if (isLoaded && (!isSignedIn || error)) markAppReady();
  }, [isLoaded, isSignedIn, error]);

  function backToLogin() {
    setToken(null);
    setTokenReady(false);
    setLocalSession(false);
    setError(null);
    setTokenProvider(null);
    void signOut();
  }

  if (!isLoaded || (isSignedIn && !tokenReady && !error)) {
    return (
      <div className="login-page">
        <div className="login-orb orb-one" /><div className="login-orb orb-two" />
        <div className="login-card">
          <Spinner label="Signing you in…" />
          <button className="link-btn" onClick={backToLogin}>Cancel and go back</button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="login-page">
        <div className="login-orb orb-one" /><div className="login-orb orb-two" />
        <div className="login-card">
          <div className="login-intro">
            <span className="login-eyebrow">SIGN-IN INTERRUPTED</span>
            <h1>Couldn't complete sign in</h1>
            <p>{error}</p>
          </div>
          <div className="clerk-signin">
            <SignInButton mode="modal">
              <button className="btn primary clerk-btn"><span>Try again with Clerk</span><span className="arrow">→</span></button>
            </SignInButton>
          </div>
          <button className="link-btn" onClick={backToLogin}>Back to sign in</button>
        </div>
      </div>
    );
  }

  if (!isSignedIn) {
    if (localSession) {
      return <App onExternalSignOut={() => {
        setToken(null);
        setLocalSession(false);
      }} />;
    }
    return (
      <Login
        clerkEnabled
        onSignedIn={(_user: AuthUser) => {
          setLocalSession(true);
        }}
      />
    );
  }

  return (
    <App onExternalSignOut={() => {
      setToken(null);
      setTokenReady(false);
      setTokenProvider(null);
      void signOut();
    }} />
  );
}
