"use client";

import { useState } from "react";
import { Star } from "lucide-react";
import { useEditorial } from "@/components/editorial/EditorialProvider";
import { Button, Card, Notice, PageHeader } from "@/components/editorial/ui";
import { STYLE_MERGES } from "@/lib/wa/punch";

type Result = { matched: number; saved: number; remaining: number; sample?: string[] };

export default function StylesPage() {
  const { brand, toast } = useEditorial();
  const [result, setResult] = useState<Result | null>(null);
  async function run(from: string, to: string, confirm: boolean) {
    const response = await fetch("/api/cms/styles/merge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand, from, to, confirm }) });
    const body = await response.json();
    if (!response.ok) { toast(body.error || "The styles could not be merged.", "error"); return; }
    setResult(body);
    if (confirm) toast(body.saved ? `${body.saved} ratings now use ${to}.` : "No ratings changed.", body.saved ? "success" : "error");
  }
  return <>
    <PageHeader icon={Star} title="Styles" lede="Near-duplicate styles stay as they are until you merge them. Each rating is saved as its own revision." />
    <Card>
      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 10 }}>
        {(STYLE_MERGES).map(item => <li key={item.from}>
          <strong>{item.from}</strong> → {item.to}
          <span style={{ display: "inline-flex", gap: 8, marginLeft: 12 }}>
            <Button size="sm" onClick={() => run(item.from, item.to, false)}>Preview</Button>
            <Button size="sm" variant="primary" onClick={() => run(item.from, item.to, true)}>Merge</Button>
          </span>
        </li>)}
      </ul>
    </Card>
    {result && <div style={{ marginTop: 16 }}><Notice>{result.matched} ratings use that style.{result.saved ? ` ${result.saved} saved.` : ""}{result.remaining ? ` ${result.remaining} still to merge. Run it again.` : ""}</Notice></div>}
  </>;
}
