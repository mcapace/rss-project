"use client";

import { useEffect, useState } from "react";
import { Tags } from "lucide-react";
import { useEditorial } from "@/components/editorial/EditorialProvider";
import { Button, Card, Field, Notice, PageHeader } from "@/components/editorial/ui";

type Result = { matched: number; saved: number; remaining: number; sample?: string[]; failures?: { title: string; reason: string }[] };

export default function TagsPage() {
  const { brand, toast } = useEditorial();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [list, setList] = useState<{ name: string; count: number }[] | null>(null);
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/cms/tags?brand=${encodeURIComponent(brand)}`, { signal: controller.signal })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error || "The tag list could not be loaded."); setList(Array.isArray(body.tags) ? body.tags : []); setListError(""); })
      .catch(failure => { if (!controller.signal.aborted) setListError(failure instanceof Error ? failure.message : "The tag list could not be loaded."); });
    return () => controller.abort();
  }, [brand, reload]);
  const shown = (list ?? []).filter(tag => tag.name.toLowerCase().includes(filter.trim().toLowerCase()));
  async function run(confirm: boolean) {
    const response = await fetch("/api/cms/tags", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand, from, to, confirm }) });
    const body = await response.json();
    if (!response.ok) { toast(body.error || "The tags could not be changed.", "error"); return; }
    setResult(body);
    if (confirm && body.saved) setReload(value => value + 1);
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
    <div style={{ marginTop: 16 }}><Card>
      <Field label={list ? `All tags (${list.length})` : "All tags"} htmlFor="tag-filter" hint="Every tag in use on stories, most used first, with the number of stories. Choose one to put it in Tag to change.">
        <input id="tag-filter" className="ed-input" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Filter the list" />
      </Field>
      {listError ? <Notice tone="error">{listError}</Notice> : !list ? <p className="ed-muted" style={{ marginTop: 12 }}>Loading the tags…</p>
        : shown.length ? <div className="ed-taglist">{shown.slice(0, 600).map(tag => <button key={tag.name} type="button" onClick={() => { setFrom(tag.name); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{tag.name}<small>{tag.count}</small></button>)}</div>
        : <p className="ed-muted" style={{ marginTop: 12 }}>{list.length ? `No tag matches “${filter.trim()}”.` : "No story has a tag yet."}</p>}
      {shown.length > 600 && <p className="ed-muted" style={{ marginTop: 8 }}>Showing the 600 most used. Filter to find the rest.</p>}
    </Card></div>
  </>;
}
