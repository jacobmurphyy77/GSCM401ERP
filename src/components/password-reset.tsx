"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { validEmployeePassword } from "@/src/lib/employee-management";
import { createRecoveryClient } from "@/src/lib/supabase/recovery-client";
import { Brand } from "./brand";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
const linkError = "This reset link has expired or is invalid. Request a new email below and open the newest link.";

export function PasswordReset() {
  const supabase = useMemo(() => createRecoveryClient(), []);
  const initialization = useRef<Promise<string | null> | null>(null);
  const [mode, setMode] = useState<"checking" | "request" | "ready" | "complete">("checking");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    // Reuse the promise during React's effect replay so a one-use callback is
    // never consumed twice. Remove credentials from the URL before any request.
    initialization.current ??= (async () => {
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const query = new URLSearchParams(window.location.search);
      window.history.replaceState(window.history.state, "", window.location.pathname);
      if (fragment.has("error") || query.has("error") || query.has("code")) throw new Error(linkError);
      const accessToken = fragment.get("access_token"), refreshToken = fragment.get("refresh_token");
      if (!accessToken && !refreshToken && !fragment.has("type")) return null;
      if (fragment.get("type") !== "recovery" || !accessToken || !refreshToken) throw new Error(linkError);
      const { data, error: sessionError } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      if (sessionError || !data.session || !data.user) throw new Error(linkError);
      return data.user.email || "your account";
    })();
    let active = true;
    void initialization.current.then((accountEmail) => {
      if (!active) return;
      if (accountEmail) { setEmail(accountEmail); setMode("ready"); }
      else setMode("request");
    }).catch(() => {
      if (active) { setError(linkError); setMode("request"); }
    });
    return () => { active = false; };
  }, [supabase]);

  async function sendReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const { error: sendError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}${basePath}/reset-password/`,
      });
      if (sendError) { setError(sendError.message); return; }
      setMessage("If an account exists for this email, a reset link is on its way. Check your inbox and junk folder, then open the newest email. You do not need your old password.");
    } catch { setError("The email could not be requested. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (!validEmployeePassword(password)) { setError("Use 12–72 characters including uppercase, lowercase, a number, and a symbol, with no spaces at either end."); return; }
    if (password !== confirm) { setError("The new passwords do not match."); return; }
    setBusy(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) { setError(updateError.message); return; }
      setPassword(""); setConfirm(""); setMode("complete");
      // Only the isolated recovery session is cleared; other browser accounts
      // are untouched. A sign-out failure cannot undo a successful password save.
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    } catch { setError("Your password could not be saved. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  return <main className="auth-page"><section className="auth-card password-reset-card">
    <Brand/>
    <h1>{mode === "complete" ? "Password changed" : mode === "ready" ? "Choose a new password" : "Reset your password"}</h1>
    {mode === "checking" && <p role="status">Checking your reset link…</p>}
    {mode === "request" && <>
      <p className="muted">Enter the email for your customer or employee account. We’ll send you a link to choose a new password. No sign-in needed.</p>
      <form className="password-reset-form" onSubmit={sendReset}>
        <label>Email address<input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy}/></label>
        <button className="primary" disabled={busy}>{busy ? "Sending…" : "Send reset email"}</button>
      </form>
    </>}
    {mode === "ready" && <>
      <p className="muted">Set a new password for <strong>{email}</strong>. You do not need your old password.</p>
      <form className="password-reset-form" onSubmit={savePassword}>
        <label>New password<input type="password" required minLength={12} maxLength={72} autoComplete="new-password" aria-describedby="password-rules" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy}/></label>
        <p id="password-rules" className="footnote">Use 12–72 characters with uppercase, lowercase, a number, and a symbol.</p>
        <label>Confirm new password<input type="password" required minLength={12} maxLength={72} autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} disabled={busy}/></label>
        <button className="primary" disabled={busy}>{busy ? "Saving…" : "Save new password"}</button>
      </form>
      <button className="link-button" disabled={busy} onClick={() => { setPassword(""); setConfirm(""); setError(""); setMode("request"); }}>Need a fresh reset link?</button>
    </>}
    {mode === "complete" && <p role="status">Your new password is saved. You can now sign in to the shop or employee workspace.</p>}
    {error && <p className="notice" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    <a className="link-button" href={`${basePath}/employee/`}>Go to employee sign-in</a>
    <a className="link-button" href={`${basePath}/`}>Back to the customer shop</a>
  </section></main>;
}
