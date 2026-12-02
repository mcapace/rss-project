"use client";

import { useState } from "react";
import { Tags } from "lucide-react";
import { useEditorial } from "@/components/editorial/EditorialProvider";
import { Button, Card, Field, Notice, PageHeader } from "@/components/editorial/ui";

type Result = { matched: number; saved: number; remaining: number; sample?: string[]; failures?: { title: string; reason: string }[] };

export default function TagsPage() {
  const { brand, toast } = useEditorial();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  async function run(confirm: boolean) {
    const response = await fetch("/api/cms/tags", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand, from, to, confirm }) });
    const body = await response.json();
    if (!response.ok) { toast(body.error || "The tags could not be changed.", "error"); return; }
    setResult(body);
    if (confirm) toast(body.saved ? `${body.saved} documents now use “${to}”.` : "No documents changed.", body.saved ? "success" : "error");
  }
  return <>
    <PageHeader icon={Tags} title="Tags" lede="Rename a tag everywhere it is used. Each document is saved as its own revision. Preview first." />
    <Card>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Tag to change" htmlFor="tag-from"><input id="tag-from" className="ed-input" value={from} onChange={event => setFrom(event.target.value)} placeholder="Proper Twelve" /></Field>
        <Field label="Tag to keep" htmlFor="tag-to"><input id="tag-to" className="ed-input" value={to} onChange={event => setTo(event.target.value)} placeholder="Proper No. Twelve" /></Field>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <Button type="button" onClick={() => run(false)}>Preview</Button>
        <Button type="button" variant="primary" onClick={() => run(true)}>Rename</Button>
      </div>
    </Card>
    {result && <div style={{ marginTop: 16 }}><Notice>{result.matched} documents use that tag.{result.saved ? ` ${result.saved} saved.` : ""}{result.remaining ? ` ${result.remaining} still to rename. Run it again.` : ""}</Notice>
      {!!result.sample?.length && <Card><ul>{result.sample.map(title => <li key={title}>{title}</li>)}</ul></Card>}
    </div>}
  </>;
}
