import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Field, Notice, message } from "./ui";
import { clearPendingSetup, pendingSetupFor } from "./accountSetup";
import { minimumPasswordLength, passwordInputError, passwordUpdateError } from "./passwordPolicy";
export function Login({
  auth,
}: {
  auth: SupabaseClient;
}) {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await auth.auth.signInWithPassword({ email, password });
      if (result.error)
        throw new Error("Unable to sign in. Check your credentials or contact your administrator.");
      setPassword("");
      clearPendingSetup();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function signInWithGoogle() {
    setBusy(true);
    setError("");
    try {
      const redirectTo = new URL("/auth/callback", location.origin).toString();
      sessionStorage.setItem("one-concept-oauth-login", "google");
      const result = await auth.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo },
      });
      if (result.error) {
        sessionStorage.removeItem("one-concept-oauth-login");
        throw new Error("Google sign-in could not be started. Please try again or use email and password.");
      }
      clearPendingSetup();
    } catch (e) {
      sessionStorage.removeItem("one-concept-oauth-login");
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <div className="auth-layout">
      <section className="auth-story">
        <div className="brand">
          <img className="brand-mark" src="/one-concept-icon.png" width="43" height="43" alt="" /> One Concept
        </div>
        <p className="eyebrow">THE REVIEW WORKSPACE</p>
        <h1>
          Good learning starts
          <br />
          with a human review.
        </h1>
        <p>
          A shared space to check every detail, leave useful feedback, and
          publish with confidence.
        </p>
        <div className="steps">
          <span>01 · Read</span>
          <span>02 · Review</span>
          <span>03 · Publish</span>
        </div>
      </section>
      <section className="auth-panel">
        <form onSubmit={submit}>
          <p className="eyebrow">INVITED REVIEWERS</p>
          <h2>Welcome back</h2>
          <p>Sign in with your own invited account to continue.</p>
          {error && <Notice error>{error}</Notice>}
          <Field title="Email address">
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
          </Field>
          <Field title="Password">
            <input type="password" autoComplete="current-password" required minLength={1}
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <button className="primary" disabled={busy}>
            {busy ? "Please wait…" : "Sign in"}
          </button>
          <div className="auth-divider" role="separator"><span>or</span></div>
          <button type="button" className="google-button" disabled={busy} onClick={() => void signInWithGoogle()}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" />
              <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
              <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
              <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
            </svg>
            Continue with Google
          </button>
          <a href="/account?mode=forgot">Forgot your password?</a>
        </form>
        <p className="muted">
          Private workspace · Your learning app account does not automatically
          grant review access.
        </p>
        <p><a href="/account">Create or manage a learner account</a></p>
      </section>
    </div>
  );
}

export function AccountSetup({
  auth,
  email,
  flow,
  onPasswordSet,
}: {
  auth: SupabaseClient;
  email: string;
  flow: "invite" | "recovery" | "setup";
  onPasswordSet: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [factors, setFactors] = useState<{ id: string; friendly_name?: string }[]>([]);
  const [factor, setFactor] = useState("");
  const [code, setCode] = useState("");
  const [needsMfa, setNeedsMfa] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  async function verifyAccount() {
    const { data, error } = await auth.auth.getUser();
    if (error || !data.user)
      throw new Error("Could not verify this account. Check your connection and try again.");
    if (!pendingSetupFor(data.user.id)) {
      clearPendingSetup();
      throw new Error("The account changed. Sign out and open a new password link for the right account.");
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const inputError = passwordInputError(password, confirmation);
    if (inputError) {
      setError(inputError);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await verifyAccount();
      if (needsMfa) {
        const verified = await auth.auth.mfa.challengeAndVerify({ factorId: factor, code });
        if (verified.error)
          throw new Error("The authenticator code was not accepted. Try the current six-digit code.");
        setCode("");
        setNeedsMfa(false);
        await verifyAccount();
      }
      const { error } = await auth.auth.updateUser({ password });
      if (error && (error.code === "insufficient_aal" || error.message.includes("AAL2 session is required to update email or password"))) {
        const listed = await auth.auth.mfa.listFactors();
        const verified = listed.data?.totp.filter((item) => item.status === "verified") || [];
        if (listed.error || !verified.length)
          throw new Error("This account needs an authenticator to change its password. Contact your account administrator if you cannot access it.");
        setFactors(verified);
        setFactor(verified[0].id);
        setNeedsMfa(true);
        throw new Error("Enter the current code from your authenticator app, then save your password again.");
      }
      if (error)
        throw new Error(passwordUpdateError(error));
      setPassword("");
      setConfirmation("");
      onPasswordSet();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth-layout">
      <section className="auth-story">
        <div className="brand"><img className="brand-mark" src="/one-concept-icon.png" width="43" height="43" alt="" /> One Concept</div>
        <p className="eyebrow">ONE ACCOUNT · TWO EXPERIENCES</p>
        <h1>Learn and review<br />with one account.</h1>
        <p>Your verified email and password work in both the One Concept learning app and this review workspace. Reviewer access is granted by the owner.</p>
      </section>
      <section className="auth-panel">
        <form onSubmit={submit}>
          <p className="eyebrow">{flow === "invite" ? "INVITATION ACCEPTED" : "ACCOUNT SECURITY"}</p>
          <h2>{flow === "invite" ? "Finish creating your account" : "Set your password"}</h2>
          <p>{flow === "invite" ? "Your email is confirmed. Choose a password to finish setup." : "Choose a new password for your One Concept account."}</p>
          {error && <Notice error>{error}</Notice>}
          <Field title="Verified email"><input type="email" value={email} readOnly /></Field>
          <p>Use at least {minimumPasswordLength} characters. The password must also meet your account's security requirements.</p>
          <Field title="Password"><input type={showPassword ? "text" : "password"} autoComplete="new-password" required value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} /></Field>
          <Field title="Confirm password"><input type={showPassword ? "text" : "password"} autoComplete="new-password" required value={confirmation} onChange={(e) => { setConfirmation(e.target.value); setError(""); }} /></Field>
          <button type="button" className="text-button password-visibility" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? "Hide passwords" : "Show passwords"}</button>
          {needsMfa && <>
            <p>This account has an enrolled authenticator. Supabase requires its current code to change the password; the reset link alone cannot remove that protection.</p>
            {factors.length > 1 && <Field title="Authenticator"><select value={factor} onChange={(e) => setFactor(e.target.value)}>
              {factors.map((item) => <option key={item.id} value={item.id}>{item.friendly_name || "Authenticator"}</option>)}
            </select></Field>}
            <Field title="Current six-digit code"><input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          </>}
          <button className="primary" disabled={busy}>{busy ? "Saving…" : "Save password and continue"}</button>
        </form>
        <p className="muted">{flow === "invite" ? "After setup, submit your reviewer name for owner approval in Settings. Authenticator use starts off and can be enabled there." : "Your existing reviewer permissions and security settings remain in place."}</p>
      </section>
    </main>
  );
}
export function Mfa({
  auth,
  onVerified,
}: {
  auth: SupabaseClient;
  onVerified: () => void;
}) {
  const [factorsReady, setFactorsReady] = useState(false),
    [factors, setFactors] = useState<{ id: string; friendly_name?: string }[]>(
      [],
    ),
    [factor, setFactor] = useState(""),
    [secret, setSecret] = useState(""),
    [qr, setQr] = useState(""),
    [code, setCode] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    auth.auth.mfa.listFactors().then(({ data, error }) => {
      if (!active) return;
      if (error) setError("Unable to load authenticators.");
      else {
        setFactorsReady(true);
        setFactors(data.totp);
        setFactor(data.totp[0]?.id || "");
      }
    });
    return () => {
      active = false;
    };
  }, [auth]);
  async function enroll() {
    setBusy(true);
    setError("");
    try {
      const { data, error } = await auth.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "One Concept " + new Date().toISOString(),
      });
      if (error)
        throw new Error(
          "Unable to add an authenticator. Try again or contact your administrator.",
        );
      setFactor(data.id);
      setSecret(data.totp.secret);
      setQr(data.totp.qr_code);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { error } = await auth.auth.mfa.challengeAndVerify({
        factorId: factor,
        code,
      });
      if (error)
        throw new Error(
          "The code was not accepted. Try the current six-digit code.",
        );
      setSecret("");
      setQr("");
      setCode("");
      onVerified();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card narrow">
      <p className="eyebrow">SECURE ACCESS</p>
      <h1>Verify your authenticator</h1>
      <p>
        Review and publication actions require a code from your authenticator
        app.
      </p>
      {error && <Notice error>{error}</Notice>}
      {!factor ? (
        <button
          className="primary"
          disabled={busy || !factorsReady}
          onClick={enroll}
        >
          Set up authenticator
        </button>
      ) : (
        <form onSubmit={verify}>
          {factors.length > 1 && (
            <Field title="Authenticator">
              <select
                value={factor}
                onChange={(e) => setFactor(e.target.value)}
              >
                {factors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.friendly_name || "Authenticator"}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {qr && (
            <img
              className="qr"
              src={qr}
              alt="Scan with your authenticator app"
            />
          )}
          {secret && (
            <p>
              Or enter this setup key: <code className="break">{secret}</code>
            </p>
          )}
          <Field title="Six-digit code">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6}"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          <button className="primary" disabled={busy}>
            {busy ? "Verifying…" : "Verify and continue"}
          </button>
        </form>
      )}
      <p className="muted">
        Lost access to your authenticator? Contact the trusted project owner for
        account recovery.
      </p>
    </section>
  );
}
