import React from "react";
import ReactDOM from "react-dom/client";
import { ClerkProvider } from "@clerk/react";
import App from "./App";
import ClerkGate from "./ClerkGate";
import ClerkErrorBoundary from "./ClerkErrorBoundary";
import "./styles.css";
import "./polish.css";
import "./groups.css";
import "./uifix.css";
import "./table-ui.css";
import "./controls.css";
import "./widgets.css";
import "./skeleton-ui.css";
import "./selection.css";

const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;
// Dates are now raw (no timezone conversion); drop the old preference.
localStorage.removeItem("currentrms.timeZone");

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

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{tree}</React.StrictMode>,
);
