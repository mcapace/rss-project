"use client";

import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { useEditorial } from "@/components/editorial/EditorialProvider";
import { useAsync } from "@/components/editorial/hooks";
import { Button, Card, Empty, Field, Notice, PageHeader } from "@/components/editorial/ui";

type Issue = { id: string; name: string; season: string | null; year: number | null; on_sale: string | null; cover_url: string; blurb: string; digital_url: string };

export default function IssuesPage() {
  const { brand, toast } = useEditorial();
  const [form, setForm] = useState({ name: "", season: "Spring", year: "2027", on_sale: "", blurb: "", cover_url: "", digital_url: "" });
  const list = useAsync(`magazine-issues:${brand}`, async () => {
    const response = await fetch(`/api/cms/magazine-issues?brand=${brand}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "The issue list is not available yet.");
    return body.issues as Issue[];
  });
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/cms/magazine-issues", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand, ...form, year: form.year ? Number(form.year) : null }) });
    const body = await response.json();
    if (!response.ok) { toast(body.error || "The issue could not be saved.", "error"); return; }
    toast(`${form.name} is on the issue list.`, "success");
    setForm({ ...form, name: "", blurb: "" });
    list.reload();
  }
  return <>
    <PageHeader icon={CalendarDays} title="Issues" lede="The print issues editors manage. An issue shows in the ratings finder and on the magazine page only after one of its reviews is live." />
    {list.error && <Notice tone="error">{list.error}</Notice>}
    <Card>
      <form onSubmit={save} style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr .7fr .5fr", gap: 10 }}>
          <Field label="Name" htmlFor="issue-name"><input id="issue-name" className="ed-input" required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Spring 2027" /></Field>
          <Field label="Season" htmlFor="issue-season"><select id="issue-season" className="ed-input" value={form.season} onChange={event => setForm({ ...form, season: event.target.value })}>{["Winter", "Spring", "Summer", "Fall"].map(season => <option key={season}>{season}</option>)}</select></Field>
          <Field label="Year" htmlFor="issue-year"><input id="issue-year" className="ed-input" inputMode="numeric" value={form.year} onChange={event => setForm({ ...form, year: event.target.value })} /></Field>
        </div>
        <Field label="On sale" htmlFor="issue-sale"><input id="issue-sale" className="ed-input" type="date" value={form.on_sale} onChange={event => setForm({ ...form, on_sale: event.target.value })} /></Field>
        <Field label="Blurb" htmlFor="issue-blurb"><textarea id="issue-blurb" className="ed-textarea" rows={3} value={form.blurb} onChange={event => setForm({ ...form, blurb: event.target.value })} /></Field>
        <Field label="Cover image URL" htmlFor="issue-cover"><input id="issue-cover" className="ed-input" value={form.cover_url} onChange={event => setForm({ ...form, cover_url: event.target.value })} /></Field>
        <Field label="Digital edition link" htmlFor="issue-digital"><input id="issue-digital" className="ed-input" value={form.digital_url} onChange={event => setForm({ ...form, digital_url: event.target.value })} /></Field>
        <Button type="submit">Add issue</Button>
      </form>
    </Card>
    <div style={{ display: "grid", gap: 10, marginTop: 16 }}>
      {list.data?.length ? list.data.map(issue => <Card key={issue.id}><strong>{issue.name}</strong><p style={{ margin: "6px 0 0", color: "var(--muted)" }}>{issue.blurb || "No blurb yet."}</p></Card>) : !list.loading && <Empty icon={CalendarDays} title="No issues yet" text="Add Spring 2027, then tag reviews with it." />}
    </div>
  </>;
}
