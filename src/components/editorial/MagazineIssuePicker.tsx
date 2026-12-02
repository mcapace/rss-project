"use client";

import { useState } from "react";
import Link from "next/link";
import type { CmsDocument } from "@/lib/cms/types";
import { useEditorial } from "./EditorialProvider";
import { useAsync } from "./hooks";
import { Field } from "./ui";

/** Kinds that run in a magazine issue. */
export const MAGAZINE_ISSUE_KINDS: CmsDocument["kind"][] = ["article", "rating", "product_review", "legacy_record"];

/**
 * The issue a story or review runs in, chosen from the issue list. Changing it saves at once as its own revision (a
 * review's issue name follows), so it waits while the page has unsaved edits.
 */
export function MagazineIssuePicker({ document, dirty, onChanged }: { document: CmsDocument; dirty: boolean; onChanged: (document: CmsDocument) => void }) {
  const { data, href, mutationVersion, toast } = useEditorial();
  const issues = useAsync(`magazine-issues:${document.brand}:${mutationVersion}`, signal => data.listMagazineIssues(document.brand, signal));
  const [saving, setSaving] = useState(false);
  const current = document.magazine_issue_id ?? "";
  const known = issues.data?.find(issue => issue.id === current);

  async function change(value: string) {
    setSaving(true);
    try {
      const saved = await data.setDocumentMagazineIssue(document.id, document.revision, value || null);
      onChanged(saved);
      const next = issues.data?.find(issue => issue.id === value);
      toast(next ? `In ${next.name}.` : "Taken out of its issue.", "success");
    } catch (failure) {
      toast(failure instanceof Error ? failure.message : "The issue could not be changed.", "error");
    } finally { setSaving(false); }
  }

  const hint = dirty ? "Save your changes first; moving to another issue saves on its own."
    : issues.error ? issues.error
    : "It shows in the Issue filter and on the magazine page once a review from the issue is live.";
  return <Field label="Issue" htmlFor="ed-magazine-issue" hint={hint}>
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <select id="ed-magazine-issue" className="ed-select" value={current} disabled={saving || dirty || (issues.loading && !issues.data)} onChange={event => void change(event.target.value)}>
        <option value="">No issue</option>
        {current && !known && <option value={current}>{issues.loading ? "Loading…" : "Current issue"}</option>}
        {(issues.data ?? []).map(issue => <option key={issue.id} value={issue.id}>{issue.name}</option>)}
      </select>
      {current && <Link className="ed-link" style={{ whiteSpace: "nowrap", fontSize: 12.5 }} href={href("/cms/library", { magazine_issue: current })}>All in it</Link>}
    </div>
  </Field>;
}
