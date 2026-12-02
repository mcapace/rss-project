"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarClock, CalendarDays, Pencil, Plus, Send } from "lucide-react";
import { BRAND_NAMES, formatDateTime, localInputToIso, relativeTime } from "@/lib/editorial/helpers";
import type { MagazineIssuePublishResult } from "@/lib/editorial/data";
import { MAGAZINE_SEASONS, type MagazineIssue, type MagazineIssueFields, type MagazineSeason } from "@/lib/cms/magazine";
import { useEditorial } from "./EditorialProvider";
import { useAsync } from "./hooks";
import { Button, Card, Dialog, Empty, Field, LinkButton, Notice, PageHeader, Segmented, SkeletonRows } from "./ui";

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

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Publish or schedule a whole issue: every story and review in it that is ready. Items still flagged in the review
 * queue stay back, and so does anything an editor took down; the result lists what did not go and why.
 */
function PublishIssueDialog({ issue, onClose, onDone }: { issue: MagazineIssue; onClose: () => void; onDone: () => void }) {
  const { data, href, toast } = useEditorial();
  const [mode, setMode] = useState<"now" | "schedule">("now");
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MagazineIssuePublishResult | null>(null);
  const live = issue.live_ratings + issue.live_stories;

  async function publish() {
    const at = mode === "schedule" ? localInputToIso(when) : null;
    if (mode === "schedule" && (!at || Date.parse(at) <= Date.now())) { setError("Choose a time in the future to schedule the issue."); return; }
    setBusy(true); setError(null);
    try {
      const done = await data.publishMagazineIssue(issue.id, at);
      setResult(done);
      onDone();
      const back = done.skipped.length ? ` ${done.skipped.length} stayed back.` : "";
      toast(done.published ? `${plural(done.published, "item")} ${at ? "scheduled" : "published"} in ${done.name}.${back}` : `Nothing new went out in ${done.name}.${back}`, done.published ? "success" : "error");
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The issue could not be published."); }
    finally { setBusy(false); }
  }

  const action = mode === "schedule" ? `Schedule ${plural(issue.ready, "item")}` : `Publish ${plural(issue.ready, "item")} now`;
  return <Dialog open onClose={onClose} title={`Publish ${issue.name}`}
    description="Every story and review in the issue that is ready goes live together, or at the time you choose."
    footer={result ? <Button variant="primary" onClick={onClose}>Done</Button>
      : <><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" icon={mode === "schedule" ? CalendarClock : Send} onClick={() => void publish()} disabled={busy || (mode === "schedule" && !when)}>{busy ? "Working…" : action}</Button></>}>
    <div style={{ display: "grid", gap: 14 }}>
      {error && <Notice tone="error">{error}</Notice>}
      {result ? <>
        <Notice tone={result.published ? "success" : "warning"}>
          {result.published ? `${plural(result.published, "item")} ${mode === "schedule" ? "scheduled" : "published"}.` : "Nothing new went out."}
          {result.already ? ` ${result.already} already live.` : ""}{result.unpublished ? ` ${result.unpublished} taken down and left down.` : ""}
        </Notice>
        {result.skipped.length > 0 && <div style={{ fontSize: 13 }}>
          <strong>{plural(result.skipped.length, "item")} stayed back</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{result.skipped.slice(0, 15).map(item => <li key={item.id}><a className="ed-link" href={href(`/cms/doc/${item.id}`)}>{item.title || "Untitled"}</a>: {/requiring review/i.test(item.reason) ? "still in the review queue." : item.reason}</li>)}</ul>
          {result.skipped.length > 15 && <p className="muted">And {result.skipped.length - 15} more.</p>}
        </div>}
      </> : <>
        <p style={{ margin: 0, fontSize: 14 }}>
          <strong>{plural(issue.ready, "item")}</strong> ready to go: drafts and items under review in this issue.
          {live ? ` ${live} already live.` : ""}
          {issue.scheduled ? ` ${issue.scheduled} already scheduled.` : ""}
        </p>
        {issue.held > 0 && <Notice tone="warning">{plural(issue.held, "item")} still in the review queue {issue.held === 1 ? "stays" : "stay"} back until {issue.held === 1 ? "it is" : "they are"} resolved. <LinkButton size="sm" href={href("/cms/review")}>Open the review queue</LinkButton></Notice>}
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>Anything taken down stays down. A review without a score or tasting note stays back, and is listed when you publish.</p>
        <Segmented label="When" options={[{ id: "now", label: "Now" }, { id: "schedule", label: "Schedule" }]} value={mode} onChange={setMode} />
        {mode === "schedule" && <Field label="Go live at" htmlFor="ed-issue-when" hint="Your local time. The issue stays off the site, finder and magazine page until then.">
          <input id="ed-issue-when" type="datetime-local" className="ed-input" value={when} onChange={event => setWhen(event.target.value)} />
        </Field>}
      </>}
    </div>
  </Dialog>;
}

export function MagazineIssues() {
  const { brand, data, href, mutationVersion, refresh, toast } = useEditorial();
  const issues = useAsync(`magazine-issues:${brand}:${mutationVersion}`, signal => data.listMagazineIssues(brand, signal));
  const [editing, setEditing] = useState<MagazineIssue | "new" | null>(null);
  const [publishing, setPublishing] = useState<MagazineIssue | null>(null);
  const create = <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>New issue</Button>;

  return <>
    <PageHeader icon={CalendarDays} title="Issues" lede="The magazine's issues, newest first. Publish puts every ready story and review in an issue live at once, now or at a set time. An issue appears in the ratings finder and on the magazine page once one of its reviews or stories is live." actions={create} />
    {issues.error && <div style={{ marginBottom: 16 }}><Notice tone="error">{issues.error}</Notice></div>}
    {issues.loading && !issues.data ? <Card><SkeletonRows rows={6} /></Card> : !issues.data?.length ? <Card><Empty icon={CalendarDays} title="No issues yet" text="Create an issue, then put stories and reviews in it." action={create} /></Card> : <Card pad={false} className="still">
      <div className="ed-table-wrap">
        <table className="ed-table">
          <thead><tr><th>Issue</th><th className="num">Reviews</th><th className="num">Stories</th><th className="num">Live</th><th className="num">Ready</th><th className="num">Updated</th><th /></tr></thead>
          <tbody>
            {issues.data.map(issue => {
              const live = issue.live_ratings + issue.live_stories;
              return <tr key={issue.id}>
                <td><div className="title-cell"><Link href={href("/cms/library", { magazine_issue: issue.id })}>{issue.name}</Link><small>{issue.on_sale ? `On sale ${issue.on_sale}` : issue.slug}{issue.blurb ? ` · ${issue.blurb.slice(0, 80)}${issue.blurb.length > 80 ? "…" : ""}` : ""}</small></div></td>
                <td className="num">{issue.ratings}</td>
                <td className="num">{issue.stories}</td>
                <td className="num" title={live ? "Shown on the site" : "Not on the site until a review or story is live"}>{live}{issue.scheduled ? <small className="muted"> +{issue.scheduled} scheduled</small> : null}</td>
                <td className="num" title={issue.held ? `${issue.held} more in the review queue` : undefined}>{issue.ready || <span className="muted">0</span>}{issue.held ? <small className="muted"> +{issue.held} in review</small> : null}</td>
                <td className="num muted" title={issue.updated_at ? formatDateTime(issue.updated_at) : undefined}>{issue.updated_at ? relativeTime(issue.updated_at) : "—"}</td>
                <td className="num"><div style={{ display: "inline-flex", gap: 6 }}>
                  {issue.ready > 0 && <Button size="sm" variant="primary" icon={Send} onClick={() => setPublishing(issue)}>Publish</Button>}
                  <Button size="sm" icon={Pencil} onClick={() => setEditing(issue)}>Edit</Button>
                </div></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </Card>}
    {editing && <IssueDialog key={editing === "new" ? "new" : editing.id} issue={editing === "new" ? null : editing} onClose={() => setEditing(null)}
      onSaved={saved => { const created = editing === "new"; setEditing(null); toast(`${saved.name} ${created ? "created" : "saved"}.`, "success"); refresh(); }} />}
    {publishing && <PublishIssueDialog key={publishing.id} issue={publishing} onClose={() => setPublishing(null)} onDone={refresh} />}
  </>;
}
