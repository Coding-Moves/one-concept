import { createRoot } from "react-dom/client";
import { createClient } from "@supabase/supabase-js";
import { OwnerDemo } from "./OwnerDemo";
import { App } from "./App";
import { Api } from "./api";
import { hasPendingSetup, pendingSetupFor, rememberPendingSetup } from "./accountSetup";
import { readConfig } from "./config";
import "./style.css";
const root = createRoot(document.getElementById("root")!);
// Consume credentials before rendering anything or loading third-party content.
const fragment = new URLSearchParams(location.hash.slice(1));
const search = new URLSearchParams(location.search);
const oauthMarker = "one-concept-oauth-login";
const code = search.get("code");
const oauthLogin = search.get("oauth") === "google" || sessionStorage.getItem(oauthMarker) === "google";
const ownerDemo = search.get("demo") === "owner";
const callback = location.pathname === "/auth/callback";
const hasTokens = fragment.has("access_token") && fragment.has("refresh_token");
const hasAuthFragment = fragment.has("access_token") || fragment.has("refresh_token") || fragment.has("error");
const authReturn = hasAuthFragment || !!code;
// A generic recovery link can land at the site root. Keep its fragment intact
// until the public account page consumes it; a learner has no review workspace.
const publicRecovery = location.pathname === "/" && hasTokens && fragment.get("type") === "recovery";
if (publicRecovery)
  location.replace(`/account/callback${location.search}${location.hash}`);
else if (authReturn)
  history.replaceState(null, "", "/auth/callback");
async function start() {
  // The demo is selected before constructing Auth or any production API client.
  if (ownerDemo) {
    root.render(<OwnerDemo />);
    return;
  }
  try {
    const config = readConfig(import.meta.env);
    const auth = createClient(config.supabaseUrl, config.key, {
      auth: {
        detectSessionInUrl: false,
        flowType: "pkce",
        storageKey: "one-concept-review-auth",
      },
    });
    let initialError = "";
    let passwordSetup: "invite" | "recovery" | "setup" | null = null;
    if (hasTokens) {
      const { data, error } = await auth.auth.setSession({
        access_token: fragment.get("access_token")!,
        refresh_token: fragment.get("refresh_token")!,
      });
      if (error)
        initialError =
          "This invitation or recovery link is no longer valid. Request a new one.";
      else if (data.session) {
        passwordSetup = fragment.get("type") === "invite"
          ? "invite"
          : fragment.get("type") === "recovery" ? "recovery" : "setup";
        rememberPendingSetup(data.session.user.id, passwordSetup);
      }
      else
        initialError = "This email link did not open an account session. Request a new one.";
    } else if (code) {
      sessionStorage.removeItem(oauthMarker);
      const { data, error } = await auth.auth.exchangeCodeForSession(code);
      if (error)
        initialError = oauthLogin
          ? "Google sign-in could not be verified. Please try again."
          : "This email link could not be verified. Open it in the browser that requested it, or request a new one.";
      else if (data.session) {
        if (oauthLogin) {
          history.replaceState(null, "", "/");
        } else {
          passwordSetup = "setup";
          rememberPendingSetup(data.session.user.id, passwordSetup);
        }
      }
      else
        initialError = "This sign-in did not open an account session. Try again.";
    } else if (hasAuthFragment) {
      sessionStorage.removeItem(oauthMarker);
      initialError = "This sign-in link has expired or could not be verified.";
    } else if (callback) {
      sessionStorage.removeItem(oauthMarker);
      initialError = "Open your invitation or recovery link from the email, or sign in with your existing account.";
    }
    if (!passwordSetup && hasPendingSetup()) {
      const { data } = await auth.auth.getSession();
      if (data.session) passwordSetup = pendingSetupFor(data.session.user.id);
    }
    root.render(
      <App
        auth={auth}
        api={new Api(config.apiUrl, async () => {
          const { data, error } = await auth.auth.getSession();
          if (error) throw error;
          return data.session
            ? { token: data.session.access_token, userId: data.session.user.id }
            : null;
        })}
        environment={config.environment}
        passwordSetup={passwordSetup}
        initialError={initialError}
      />,
    );
  } catch {
    root.render(
      <main className="card narrow">
        <h1>Workspace configuration needed</h1>
        <p>
          The site owner needs to configure the public API origin and Supabase
          public credentials. No privileged keys belong in this website.
        </p>
      </main>,
    );
  }
}
if (!publicRecovery) void start();
