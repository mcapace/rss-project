"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Notice } from "@/components/editorial/ui";
import "@/components/editorial/editorial.css";

/** The reset link's one-time code (or token_hash), kept until the new password is saved. */
function linkParams() {
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return { code: query.get("code") || "", token_hash: query.get("token_hash") || "", error: hash.get("error_description") || query.get("error_description") || "" };
}

export default function UpdatePasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const link = linkParams();
    // Supabase sends expired or reused links back with the reason in the address; say so before anyone types.
    if (link.error) setError(`${link.error.replace(/\+/g, " ")}. Ask for a new link from the sign-in page.`);
  }, []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError(""); setMessage("");
    if (password.length < 8) { setError("Use at least 8 characters."); return; }
    if (password !== confirm) { setError("The two passwords do not match."); return; }
    setPending(true);
    try {
      const { code, token_hash } = linkParams();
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
