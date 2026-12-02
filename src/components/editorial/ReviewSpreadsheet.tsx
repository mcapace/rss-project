"use client";

import { useState } from "react";
import { FileSpreadsheet, Upload } from "lucide-react";
import type { ReviewImportResult } from "@/lib/editorial/data";
import { useEditorial } from "./EditorialProvider";
import { useAsync } from "./hooks";
import { Button, Card, Field, LinkButton, Notice, SectionHead } from "./ui";

const HEADER = "title, score, abv, price, style, taster, producer, note";

/**
 * When the PDF layout is awkward, editors paste or upload the Buying Guide as a spreadsheet. Preview reads it and lists
 * what it found and what to fix; Import creates the rows as rating drafts held for review in the chosen issue.
 */
export function ReviewSpreadsheet() {
  const { brand, data, href, mutationVersion, toast } = useEditorial();
  const issues = useAsync(`magazine-issues:${brand}:${mutationVersion}`, signal => data.listMagazineIssues(brand, signal));
  const [csv, setCsv] = useState("");
  const [issueId, setIssueId] = useState("");
  const [preview, setPreview] = useState<ReviewImportResult | null>(null);
  const [done, setDone] = useState<ReviewImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(confirm: boolean) {
    setBusy(true); setError(null);
    try {
      const result = await data.importReviewSpreadsheet({ brand, csv, issueId: issueId || null, confirm });
      if (confirm) {
        setDone(result); setPreview(null);
        toast(`${result.created ?? 0} reviews created${result.updated ? `, ${result.updated} updated` : ""}. They wait in the review queue.`, "success");
      } else { setPreview(result); setDone(null); }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The spreadsheet could not be read."); }
    finally { setBusy(false); }
  }

  const change = (next: string) => { setCsv(next); setPreview(null); setDone(null); };
  const rows = preview?.rows ?? [];

  return <Card>
    <SectionHead title="Review spreadsheet" detail={`When the PDF layout is awkward, paste the Buying Guide or upload it as CSV. The first row names the columns: ${HEADER}. Nothing is created until you import the preview.`} />
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 10, alignItems: "end" }}>
        <Field label="Issue" htmlFor="ed-sheet-issue" hint="The reviews go into this issue.">
          <select id="ed-sheet-issue" className="ed-select" value={issueId} onChange={event => { setIssueId(event.target.value); setPreview(null); }}>
            <option value="">No issue</option>
            {(issues.data ?? []).map(issue => <option key={issue.id} value={issue.id}>{issue.name}</option>)}
          </select>
        </Field>
        <label className="ed-button" style={{ cursor: "pointer" }}>
          <Upload size={15} aria-hidden />Choose a CSV file
          <input type="file" accept=".csv,text/csv" hidden onChange={async event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) change(await file.text()); }} />
        </label>
      </div>
      <Field label="Spreadsheet" htmlFor="ed-sheet-csv">
        <textarea id="ed-sheet-csv" className="ed-textarea" rows={5} value={csv} placeholder={`${HEADER}\nArdbeg 10 year old,94,46,$60,Single Malt Scotch,…`} onChange={event => change(event.target.value)} style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 12.5 }} />
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Button icon={FileSpreadsheet} disabled={busy || !csv.trim()} onClick={() => void run(false)}>{busy && !preview ? "Reading…" : "Preview"}</Button>
        {preview && rows.length > 0 && <Button variant="primary" disabled={busy} onClick={() => void run(true)}>{busy ? "Importing…" : `Import ${rows.length} review${rows.length === 1 ? "" : "s"}${preview.issue ? ` into ${preview.issue.name}` : ""}`}</Button>}
        {done && <LinkButton href={href("/cms/review")} size="sm">Open the review queue</LinkButton>}
      </div>
      {preview && preview.errors.length > 0 && <Notice tone="warning"><strong>{preview.errors.length} row{preview.errors.length === 1 ? "" : "s"} to fix; they are left out.</strong><ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{preview.errors.slice(0, 20).map(item => <li key={item}>{item}</li>)}</ul></Notice>}
      {done && <Notice tone="success">{done.created ?? 0} created, {done.updated ?? 0} updated{done.unchanged ? `, ${done.unchanged} unchanged` : ""}{done.issue ? ` in ${done.issue.name}` : ""}. Each waits in the review queue.{done.failures?.length ? ` ${done.failures.length} could not be saved: ${done.failures.slice(0, 3).map(item => `row ${item.line} (${item.reason})`).join("; ")}.` : ""}</Notice>}
      {rows.length > 0 && <div className="ed-table-wrap">
        <table className="ed-table">
          <thead><tr><th>Row</th><th>Title</th><th>Style</th><th className="num">Score</th><th className="num">ABV</th><th className="num">Price</th><th>Taster</th></tr></thead>
          <tbody>{rows.slice(0, 200).map(row => <tr key={row.line}>
            <td className="muted">{row.line}</td><td>{row.title}{row.note ? <small className="muted" style={{ display: "block" }}>{row.note.slice(0, 90)}{row.note.length > 90 ? "…" : ""}</small> : null}</td>
            <td>{row.style || <span className="muted">—</span>}</td><td className="num">{row.score ?? <span className="muted">—</span>}</td>
            <td className="num">{row.abv != null ? `${row.abv}%` : <span className="muted">—</span>}</td><td className="num">{row.price != null ? `$${row.price}` : <span className="muted">—</span>}</td>
            <td>{row.taster || <span className="muted">—</span>}</td>
          </tr>)}</tbody>
        </table>
        {rows.length > 200 && <p className="muted" style={{ fontSize: 12.5 }}>And {rows.length - 200} more.</p>}
      </div>}
    </div>
  </Card>;
}
