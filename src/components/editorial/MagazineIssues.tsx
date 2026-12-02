"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarDays, Pencil, Plus } from "lucide-react";
import { BRAND_NAMES, formatDateTime, relativeTime } from "@/lib/editorial/helpers";
import { MAGAZINE_SEASONS, type MagazineIssue, type MagazineIssueFields, type MagazineSeason } from "@/lib/cms/magazine";
import { useEditorial } from "./EditorialProvider";
import { useAsync } from "./hooks";
import { Button, Card, Dialog, Empty, Field, Notice, PageHeader, SkeletonRows } from "./ui";

type Form = { name: string; season: MagazineSeason | ""; year: string; on_sale: string; cover_url: string; collage_url: string; blurb: string; digital_url: string };

function formFor(issue: MagazineIssue | null): Form {
  if (!issue) return { name: "", season: "", year: String(new Date().getFullYear()), on_sale: "", cover_url: "", collage_url: "", blurb: "", digital_url: "" };
  return {
    name: issue.name, season: issue.season ?? "", year: issue.year ? String(issue.year) : "", on_sale: issue.on_sale ?? "",
    cover_url: issue.cover_url, collage_url: issue.collage_url, blurb: issue.blurb, digital_url: issue.digital_url,
  };
}

const fieldsOf = (form: Form): MagazineIssueFields => ({
  name: form.name.trim(), season: form.season || null, year: /^\d{4}$/.test(form.year) ? Number(form.year) : null, on_sale: form.on_sale || null,
  cover_url: form.cover_url.trim(), collage_url: form.collage_url.trim(), blurb: form.blurb.trim(), digital_url: form.digital_url.trim(),
});

function IssueDialog({ issue, onClose, onSaved }: { issue: MagazineIssue | null; onClose: () => void; onSaved: (issue: MagazineIssue) => void }) {
  const { brand, data } = useEditorial();
  const [form, setForm] = useState<Form>(() => formFor(issue));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Form>) => setForm(value => ({ ...value, ...patch }));
  const autoName = form.season && /^\d{4}$/.test(form.year) ? `${form.season} ${form.year}` : "";
  const renaming = !!issue && !!form.name.trim() && form.name.trim() !== issue.name && issue.ratings > 0;

  async function save() {
    if (!form.name.trim() && !autoName) { setError("Give the issue a name, or a season and year."); return; }
    if (form.year && !/^\d{4}$/.test(form.year)) { setError("The year must be four digits."); return; }
    setSaving(true);
    setError(null);
    try { onSaved(await data.saveMagazineIssue(issue?.id ?? null, brand, fieldsOf(form))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The issue could not be saved."); }
    finally { setSaving(false); }
  }

  return <Dialog open onClose={onClose} title={issue ? `Edit ${issue.name}` : `New ${BRAND_NAMES[brand]} issue`}
    description="Put stories and reviews in an issue from their own page, or with the review spreadsheet in Print intake."
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={() => void save()} disabled={saving}>{saving ? "Saving…" : issue ? "Save issue" : "Create issue"}</Button></>}>
    <div style={{ display: "grid", gap: 14 }}>
      {error && <Notice tone="error">{error}</Notice>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Season" htmlFor="ed-issue-season">
          <select id="ed-issue-season" className="ed-select" value={form.season} onChange={event => set({ season: event.target.value as MagazineSeason | "" })}>
            <option value="">None</option>
            {MAGAZINE_SEASONS.map(season => <option key={season} value={season}>{season}</option>)}
          </select>
        </Field>
        <Field label="Year" htmlFor="ed-issue-year"><input id="ed-issue-year" className="ed-input" inputMode="numeric" maxLength={4} value={form.year} onChange={event => set({ year: event.target.value.replace(/\D/g, "") })} /></Field>
      </div>
      <Field label="Name" htmlFor="ed-issue-name" hint={renaming ? `Renaming changes the issue name on its ${issue?.ratings} reviews.` : autoName && !form.name ? `Left empty, it is called ${autoName}.` : "Shown on reviews, in the Issue filter and on the magazine page."}>
        <input id="ed-issue-name" className="ed-input" maxLength={120} placeholder={autoName || "Spring 2027"} value={form.name} onChange={event => set({ name: event.target.value })} />
      </Field>
      <Field label="On sale" htmlFor="ed-issue-sale"><input id="ed-issue-sale" type="date" className="ed-input" value={form.on_sale} onChange={event => set({ on_sale: event.target.value })} /></Field>
      <Field label="Cover image" htmlFor="ed-issue-cover" hint="Shown on the magazine page."><input id="ed-issue-cover" className="ed-input" placeholder="https://…/cover.jpg" value={form.cover_url} onChange={event => set({ cover_url: event.target.value })} /></Field>
      <Field label="Collage image" htmlFor="ed-issue-collage" hint="Optional. The bottle collage for the issue's ratings."><input id="ed-issue-collage" className="ed-input" placeholder="https://…/collage.jpg" value={form.collage_url} onChange={event => set({ collage_url: event.target.value })} /></Field>
      <Field label="Blurb" htmlFor="ed-issue-blurb" hint={`${form.blurb.length}/4000`}><textarea id="ed-issue-blurb" className="ed-textarea" rows={4} maxLength={4000} value={form.blurb} onChange={event => set({ blurb: event.target.value })} /></Field>
      <Field label="Digital edition" htmlFor="ed-issue-digital"><input id="ed-issue-digital" className="ed-input" placeholder="https://" value={form.digital_url} onChange={event => set({ digital_url: event.target.value })} /></Field>
    </div>
  </Dialog>;
}

export function MagazineIssues() {
  const { brand, data, href, mutationVersion, refresh, toast } = useEditorial();
  const issues = useAsync(`magazine-issues:${brand}:${mutationVersion}`, signal => data.listMagazineIssues(brand, signal));
  const [editing, setEditing] = useState<MagazineIssue | "new" | null>(null);
  const create = <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>New issue</Button>;

  return <>
    <PageHeader icon={CalendarDays} title="Issues" lede="The magazine's issues, newest first. An issue appears in the ratings finder and on the magazine page once one of its reviews or stories is live." actions={create} />
    {issues.error && <div style={{ marginBottom: 16 }}><Notice tone="error">{issues.error}</Notice></div>}
    {issues.loading && !issues.data ? <Card><SkeletonRows rows={6} /></Card> : !issues.data?.length ? <Card><Empty icon={CalendarDays} title="No issues yet" text="Create an issue, then put stories and reviews in it." action={create} /></Card> : <Card pad={false} className="still">
      <div className="ed-table-wrap">
        <table className="ed-table">
          <thead><tr><th>Issue</th><th className="num">Reviews</th><th className="num">Stories</th><th className="num">Live</th><th className="num">Updated</th><th /></tr></thead>
          <tbody>
            {issues.data.map(issue => {
              const live = issue.live_ratings + issue.live_stories;
              return <tr key={issue.id}>
                <td><div className="title-cell"><Link href={href("/cms/library", { magazine_issue: issue.id })}>{issue.name}</Link><small>{issue.on_sale ? `On sale ${issue.on_sale}` : issue.slug}{issue.blurb ? ` · ${issue.blurb.slice(0, 80)}${issue.blurb.length > 80 ? "…" : ""}` : ""}</small></div></td>
                <td className="num">{issue.ratings}</td>
                <td className="num">{issue.stories}</td>
                <td className="num" title={live ? "Shown on the site" : "Not on the site until a review or story is live"}>{live}{issue.scheduled ? <small className="muted"> +{issue.scheduled} scheduled</small> : null}</td>
                <td className="num muted" title={issue.updated_at ? formatDateTime(issue.updated_at) : undefined}>{issue.updated_at ? relativeTime(issue.updated_at) : "—"}</td>
                <td className="num"><Button size="sm" icon={Pencil} onClick={() => setEditing(issue)}>Edit</Button></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </Card>}
    {editing && <IssueDialog key={editing === "new" ? "new" : editing.id} issue={editing === "new" ? null : editing} onClose={() => setEditing(null)}
      onSaved={saved => { const created = editing === "new"; setEditing(null); toast(`${saved.name} ${created ? "created" : "saved"}.`, "success"); refresh(); }} />}
  </>;
}
