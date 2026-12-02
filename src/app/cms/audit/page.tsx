"use client";

import { ClipboardCheck } from "lucide-react";
import { useEditorial } from "@/components/editorial/EditorialProvider";
import { useAsync } from "@/components/editorial/hooks";
import { Card, Notice, PageHeader } from "@/components/editorial/ui";

type Audit = { file: number; live: number; unpublished: number; missingFromFile: string[]; missingFromCms: string[]; tests: { title: string; state: string }[]; producers: { name: string; file: number; live: number }[] };
type Triage = { total: number; groups: { label: string; count: number }[] };

export default function AuditPage() {
  const { brand } = useEditorial();
  const triage = useAsync(`triage:${brand}`, async () => {
    const response = await fetch(`/api/cms/review/report?brand=${brand}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "The review report is not available.");
    return body as Triage;
  });
  const audit = useAsync(`audit:${brand}`, async () => {
    const response = await fetch(`/api/cms/review/report?brand=${brand}&report=audit`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "The ratings audit is not available.");
    return body as Audit;
  });
  return <>
    <PageHeader icon={ClipboardCheck} title="Review report" lede="What is held by a review gate, and which ratings the public file and the CMS do not share. The live old site is not crawled from here." />
    {triage.error && <Notice tone="error">{triage.error}</Notice>}
    <Card>
      <h2 className="ed-section-title">Held for review{triage.data ? ` · ${triage.data.total}` : ""}</h2>
      <ul>{(triage.data?.groups || []).map(group => <li key={group.label}>{group.count.toLocaleString()} · {group.label}</li>)}</ul>
    </Card>
    {audit.data && <Card>
      <h2 className="ed-section-title">Ratings audit</h2>
      <p>{audit.data.file.toLocaleString()} in the public file. {audit.data.live.toLocaleString()} live in the CMS. {audit.data.unpublished.toLocaleString()} held back.</p>
      {!!audit.data.tests.length && <p>Test records: {audit.data.tests.map(item => item.title).join("; ")}</p>}
      {!!audit.data.producers.length && <ul>{audit.data.producers.map(row => <li key={row.name}>{row.name}: {row.file} in the file, {row.live} live</li>)}</ul>}
    </Card>}
  </>;
}
