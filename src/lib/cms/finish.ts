/** Rewrites an editor can preview before they are saved. */

export function replaceTag(tags: unknown, from: string, to: string): string[] | null {
  if (!Array.isArray(tags) || !from.trim() || !to.trim() || from.trim() === to.trim()) return null;
  let changed = false;
  const next = tags.flatMap(tag => {
    if (typeof tag !== "string") return [];
    if (tag.trim() !== from.trim()) return [tag.trim()];
    changed = true;
    return [to.trim()];
  });
  const unique = [...new Set(next.filter(Boolean))];
  return changed ? unique : null;
}

export type VocabularyEntry = { name: string; count: number };

/** Every tag and section in use, with how many documents carry each, most used first. Names that differ only by case or spacing are one entry, shown in their most common spelling. */
export function tallyVocabulary(rows: { tags?: unknown; section?: unknown; categories?: unknown }[]): { tags: VocabularyEntry[]; sections: VocabularyEntry[] } {
  const tally = () => new Map<string, { count: number; spellings: Map<string, number> }>();
  const tags = tally(), sections = tally();
  const add = (into: ReturnType<typeof tally>, value: unknown) => {
    if (typeof value !== "string") return;
    const name = value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const key = name.toLowerCase();
    const entry = into.get(key) ?? { count: 0, spellings: new Map<string, number>() };
    entry.count += 1;
    entry.spellings.set(name, (entry.spellings.get(name) ?? 0) + 1);
    into.set(key, entry);
  };
  for (const row of rows) {
    if (Array.isArray(row.tags)) for (const tag of new Set(row.tags)) add(tags, tag);
    const section = typeof row.section === "string" && row.section.trim() ? row.section : Array.isArray(row.categories) ? row.categories[0] : null;
    add(sections, section);
  }
  const list = (from: ReturnType<typeof tally>) => [...from.values()]
    .map(entry => ({ name: [...entry.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], count: entry.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { tags: list(tags), sections: list(sections) };
}

export function replaceStyle(category: unknown, from: string, to: string): string | null {
  if (typeof category !== "string" || !from.trim() || !to.trim()) return null;
  return category.trim() === from.trim() ? to.trim() : null;
}

export type AuditDocument = { slug: string | null; title: string; state: string; producer: string };

/** Compares the public ratings file with the documents the CMS holds. */
export function auditRatings(file: { slug: string; title: string; producer: string }[], documents: AuditDocument[]) {
  const live = new Set(documents.filter(doc => doc.state === "published" && doc.slug).map(doc => doc.slug!.toLowerCase()));
  const held = documents.filter(doc => doc.slug && !live.has(doc.slug.toLowerCase()));
  const fileSlugs = new Set(file.map(row => row.slug.toLowerCase()));
  const missingFromFile = documents.filter(doc => doc.state === "published" && doc.slug && !fileSlugs.has(doc.slug.toLowerCase()));
  const missingFromCms = file.filter(row => !documents.some(doc => doc.slug?.toLowerCase() === row.slug.toLowerCase()));
  const tests = documents.filter(doc => /map test|do not delete|\btest\b/i.test(doc.title));
  const byProducer = new Map<string, { file: number; live: number }>();
  for (const row of file) {
    const key = row.producer || "Unknown";
    const entry = byProducer.get(key) ?? { file: 0, live: 0 };
    entry.file += 1;
    byProducer.set(key, entry);
  }
  for (const doc of documents) if (doc.state === "published") {
    const key = doc.producer || "Unknown";
    const entry = byProducer.get(key) ?? { file: 0, live: 0 };
    entry.live += 1;
    byProducer.set(key, entry);
  }
  return {
    file: file.length,
    live: live.size,
    unpublished: held.length,
    missingFromFile: missingFromFile.slice(0, 40).map(doc => doc.title),
    missingFromCms: missingFromCms.slice(0, 40).map(row => row.title),
    tests: tests.map(doc => ({ title: doc.title, state: doc.state })),
    producers: [...byProducer.entries()].filter(([, counts]) => counts.file !== counts.live).slice(0, 40).map(([name, counts]) => ({ name, ...counts })),
  };
}

export function triageGroups(rows: { kind: string; reason: string }[]) {
  const groups = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.kind} · ${row.reason || "no reason recorded"}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}
