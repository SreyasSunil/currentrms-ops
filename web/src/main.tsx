import React from "react";
import ReactDOM from "react-dom/client";
import { ClerkProvider } from "@clerk/react";
import App from "./App";
import ClerkGate from "./ClerkGate";
import ClerkErrorBoundary from "./ClerkErrorBoundary";
import Splash, { shouldShowSplash } from "./experience/Splash";
import { onAppReady } from "./experience/bootSignal";
import { logSignature } from "./brand";
import "./styles.css";
import "./polish.css";
import "./groups.css";
import "./uifix.css";
import "./table-ui.css";
import "./controls.css";
import "./widgets.css";
import "./skeleton-ui.css";
import "./selection.css";
import "./range-calendar.css";
import "./progress.css";
import "./gantt.css";
import "./sales.css";
import "./experience/experience.css";
import "./premium.css";
import "./mobile.css";

const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

/**
 * /local-login deliberately does NOT mount Clerk. Other devices use this
 * route, because Clerk's development instance is localhost-only and its modal
 * can otherwise cover the email/password form.
 */
const tree = window.location.pathname === "/local-login" ? (
  <App localOnly />
) : clerkKey ? (
  <ClerkErrorBoundary>
    <ClerkProvider publishableKey={clerkKey}>
      <ClerkGate />
    </ClerkProvider>
  </ClerkErrorBoundary>
) : (
  <App />
);

/**
 * The boot splash sits above everything — including Clerk's own sign-in
 * check, which runs before <App/> mounts — until the app announces it has
 * finished checking the session (bootSignal), or a short safety timeout.
 */
function Root() {
  const [splash, setSplash] = React.useState(shouldShowSplash);
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    const done = () => setReady(true);
    // onAppReady fires immediately if the app was ready before this ran.
    const off = onAppReady(done);
    const fallback = window.setTimeout(done, 4000);
    return () => { off(); window.clearTimeout(fallback); };
  }, []);
  return <>{tree}{splash && <Splash ready={ready} onDone={() => setSplash(false)} />}</>;
}

logSignature();
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><Root /></React.StrictMode>,
);
