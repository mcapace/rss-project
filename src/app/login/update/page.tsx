"use client";

import { useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { Button, Notice } from "@/components/editorial/ui";
import "@/components/editorial/editorial.css";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export default function UpdatePasswordPage() {
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError(""); setMessage("");
    if (!url || !key) { setError("Password reset has not been connected yet."); return; }
    if (password.length < 8) { setError("Use at least 8 characters."); return; }
    const client = createClient(url, key);
    const { error: failure } = await client.auth.updateUser({ password });
    if (failure) setError("Open the link in the reset email, then choose a new password.");
    else setMessage("Your password is updated. You can sign in with it.");
  }
  return <main className="ed ed-access">
    <section className="ed-card pad ed-access-card still">
      <h1>Choose a new password</h1>
      <p>Use the link from the reset email, then set a password for this browser.</p>
      <form onSubmit={save}>
        <div className="ed-field">
          <label htmlFor="new-password">New password</label>
          <input id="new-password" className="ed-input" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={event => setPassword(event.target.value)} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {message && <Notice>{message}</Notice>}
        <Button type="submit" variant="primary">Update password</Button>
      </form>
    </section>
  </main>;
}
