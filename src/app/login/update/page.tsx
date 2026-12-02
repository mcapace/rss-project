"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Notice } from "@/components/editorial/ui";
import "@/components/editorial/editorial.css";

function UpdatePasswordForm() {
  // The reset link's one-time code (or token_hash) stays in the address until the new password is saved. Supabase
  // sends an expired or reused link back with the reason instead, which is shown before anyone types.
  const params = useSearchParams();
  const linkError = params.get("error_description");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState(linkError ? `${linkError}. Ask for a new link from the sign-in page.` : "");
  const [pending, setPending] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError(""); setMessage("");
    if (password.length < 8) { setError("Use at least 8 characters."); return; }
    if (password !== confirm) { setError("The two passwords do not match."); return; }
    setPending(true);
    try {
      const code = params.get("code") || "", token_hash = params.get("token_hash") || "";
      const response = await fetch("/api/reset/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password, code, token_hash }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The password could not be changed.");
      window.history.replaceState(null, "", window.location.pathname);
      setPassword(""); setConfirm("");
      setMessage(data.message || "Your password is updated.");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The password could not be changed."); }
    finally { setPending(false); }
  }

  return <main className="ed ed-access">
    <section className="ed-card pad ed-access-card still">
      <h1>Choose a new password</h1>
      <p>Open this page from the link in the reset email, in the same browser you asked for it from.</p>
      <form onSubmit={save}>
        <div className="ed-field">
          <label htmlFor="new-password">New password</label>
          <input id="new-password" className="ed-input" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={event => setPassword(event.target.value)} />
        </div>
        <div className="ed-field">
          <label htmlFor="confirm-password">Type it again</label>
          <input id="confirm-password" className="ed-input" type="password" autoComplete="new-password" required minLength={8} value={confirm} onChange={event => setConfirm(event.target.value)} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {message ? <Notice>{message} <Link className="ed-link" href="/cms">Open the workspace</Link></Notice>
          : <Button type="submit" variant="primary" disabled={pending}>{pending ? "Saving…" : "Update password"}</Button>}
        <p style={{ fontSize: 13 }}><Link className="ed-link" href="/login">Back to sign in</Link></p>
      </form>
    </section>
  </main>;
}

export default function UpdatePasswordPage() {
  return <Suspense><UpdatePasswordForm /></Suspense>;
}
