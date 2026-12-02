import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CMS_DOCUMENT_KINDS, CMS_MIGRATION_SOURCE_KINDS, type CmsDocument, type CmsDocumentKind, type CmsIngestInput, type CmsIngestResult, type CmsJson, type CmsJsonObject, type CmsMigrationInventory, type CmsMigrationSourceInput, type CmsMigrationSourceResult, type CmsPrintIngestResult } from "../types";

let db: PGlite;
let inheritedHistoryPrivileges: Array<{ table_name: string; can_update: boolean; can_delete: boolean; can_truncate: boolean }>;
let preRetentionUpgrade: unknown;
let postRetentionUpgrade: unknown;
let postAuxiliaryUpgrade: unknown;
let postWebArchiveUpgrade: unknown;
let magazineFixes: { issues: { name: string; season: string | null; year: number | null; sort_key: number }[]; links: Record<string, string | null>; names: Record<string, string | null> };

function source(input: Omit<CmsIngestInput, "source_hash">): CmsIngestInput {
  return { ...input, source_hash: createHash("sha256").update(JSON.stringify(input)).digest("hex") };
}

function morweb(key = "Posts:100", overrides: Partial<Omit<CmsIngestInput, "source_hash">> = {}) {
  return source({
    brand: "wa", kind: "article", source_system: "morweb", source_key: key,
    title: "Imported article", body_html: "<p>Original article.</p>",
    publication_state: "published", published_at: "2025-06-01T14:00:00Z",
    metadata: { categories: ["News"], migration: { original_date: "2025-06-01 10:00:00" } },
    source_payload: { id: key, content: "<p>Original article.</p>" },
    ...overrides,
  });
}

function webArchive(key = "public-app:edition:2026:record:1", overrides: Partial<Omit<CmsIngestInput, "source_hash">> = {}) {
  return morweb(key, {
    source_system: "web_archive", kind: "directory_entry",
    metadata: { review: { required: true, reasons: ["external_source_review_required"] } },
    source_payload: { source_url: "https://example.test/observed-source", captured_at: "2026-10-30T12:00:00Z", original: { title: "Captured public record", body: "Captured public text" } },
    ...overrides,
  });
}

function printed(issue: string, folio = 12, overrides: Partial<Omit<CmsIngestInput, "source_hash">> = {}) {
  return source({
    brand: "wa", kind: "article", source_system: "print",
    source_key: `issue:${issue}:folio:${folio}`, issue_uuid: issue,
    identity_anchor: { issue_uuid: issue, anchor_type: "printed_folio", start_page: folio },
    title: "Extracted title", body_html: "<p>Extracted copy.</p>",
    publication_state: "published", // The database must force new print intake into review.
    metadata: { warnings: ["Check image association"], media: [{ s3_key: "sample/photo.jpg" }] },
    source_payload: { pdf_sha256: "a".repeat(64), pages: [folio, folio + 1] },
    ...overrides,
  });
}

async function issue(status = "processing", brand = "wa") {
  const id = randomUUID();
  await db.query("INSERT INTO public.issues(id,brand,issue_id,issue_label,pdf_key,status,stats) VALUES($1,$2,$3,'Test issue','test.pdf',$4::issue_status,'{\"extracted_pages\":20}')", [id, brand, id, status]);
  return id;
}

async function ingest(input: CmsIngestInput) {
  const result = await db.query<{ result: CmsIngestResult }>(
    "SELECT public.cms_ingest_document($1::jsonb, 'test-importer') AS result", [JSON.stringify(input)],
  );
  return result.rows[0].result;
}

async function ingestIssue(id: string, inputs: CmsIngestInput[], token: string | null = null) {
  const result = await db.query<{ result: CmsPrintIngestResult }>(
    "SELECT public.cms_ingest_print_issue($1::uuid,$2::jsonb,'test-worker',$3::uuid) AS result", [id, JSON.stringify(inputs), token],
  );
  return result.rows[0].result;
}

async function save(id: string, revision: number, patch: object) {
  const result = await db.query<{ result: CmsDocument }>(
    "SELECT public.cms_save_document($1::uuid,$2::integer,$3::jsonb,'editor@example.test') AS result",
    [id, revision, JSON.stringify(patch)],
  );
  return result.rows[0].result;
}

function auxiliary(key = "Posts:source-version", overrides: Partial<CmsMigrationSourceInput> = {}): CmsMigrationSourceInput {
  const payload = overrides.payload ?? { id: key, content: "<script>preserved as inert source text</script>" };
  return { brand: "wa", archive_sha256: "a".repeat(64), source_kind: "post_version", source_key: key,
    payload_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"), payload, captured_at: null, ...overrides };
}

async function ingestAuxiliary(input: CmsMigrationSourceInput) {
  return (await db.query<{ result: CmsMigrationSourceResult }>(
    "SELECT public.cms_ingest_migration_source($1::jsonb,'test-archiver') AS result", [JSON.stringify(input)],
  )).rows[0].result;
}

async function count(table: string) {
  // table names below are static test-owned identifiers, never request input.
  return (await db.query<{ n: number }>(`SELECT count(*)::integer AS n FROM public.${table}`)).rows[0].n;
}

async function storedImport(id: string) {
  return (await db.query<{ records: unknown }>(
    "SELECT jsonb_build_object('document',(SELECT to_jsonb(d) FROM public.cms_documents d WHERE id=$1),'sources',(SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM public.cms_source_snapshots s WHERE document_id=$1),'revisions',(SELECT jsonb_agg(to_jsonb(r) ORDER BY revision) FROM public.cms_document_revisions r WHERE document_id=$1)) AS records", [id],
  )).rows[0].records;
}

beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;");
  // Supabase provides auth.jwt() and an extensions schema; the platform migrations read both.
  await db.exec("CREATE SCHEMA auth; CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$; CREATE SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;");
  // Supabase grants service_role ALL on newly created public tables by default.
  // A narrower GRANT alone cannot remove those inherited privileges.
  await db.exec("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;");
  const migrationDir = path.resolve(process.cwd(), "supabase/migrations");
  let preservedImportId: string | undefined;
  for (const file of readdirSync(migrationDir).filter((name) => name.endsWith(".sql")).sort()) {
    let upgradeDocumentId: string | undefined;
    if (file.endsWith("_cms_retained_content_types.sql")) {
      const imported = await ingest(morweb("Posts:pre-retention-upgrade"));
      await save(imported.document_id, 1, { title: "Existing editor's headline", metadata: { seo: { title: "Existing SEO" } } });
      await ingest(morweb("Posts:pre-retention-upgrade", { body_html: "<p>Previously captured source candidate.</p>" }));
      upgradeDocumentId = imported.document_id;
      preservedImportId = imported.document_id;
      preRetentionUpgrade = await storedImport(upgradeDocumentId);
    }
    let magazineDocs: Record<string, string> | undefined;
    if (file.endsWith("_cms_magazine_issue_fixes.sql")) {
      // Issues as cms_magazine_and_styles left them: a typo, a five-digit year, Winter ordered first, reviews with stray spaces.
      const ids: Record<string, string> = {};
      for (const [name, season, year, sort] of [["Fall 2023", "Fall", 2023, 20230], ["Fal 2023", null, 2023, 20230], ["Winter 20222", "Winter", 2022, 20220], ["Fall 2025", "Fall", 2025, 20253], ["Winter 2025", "Winter", 2025, 20250]] as const) {
        ids[name] = (await db.query<{ id: string }>("INSERT INTO public.cms_magazine_issues (brand,name,slug,season,year,sort_key) VALUES ('wa',$1,public.cms_slugify($1),$2,$3,$4) RETURNING id", [name, season, year, sort])).rows[0].id;
      }
      magazineDocs = {};
      for (const [key, issue] of [["typo", "Fal 2023"], ["spaced", "Winter 2025"], ["year", "Winter 20222"]] as const) {
        const doc = await ingest(morweb(`Posts:magazine-${key}`, { kind: "rating", title: `A ${key} bottle`, metadata: { rating: { score: 90, issue: issue === "Winter 2025" ? " Winter 2025 " : issue } } }));
        await db.query("UPDATE public.cms_documents SET magazine_issue_id=$1 WHERE id=$2", [ids[issue], doc.document_id]);
        magazineDocs[key] = doc.document_id;
      }
      magazineDocs.story = (await ingest(morweb("Posts:magazine-story", { metadata: { tags: ["Bourbon", "summer 2017"] } }))).document_id;
      magazineDocs.twoTags = (await ingest(morweb("Posts:magazine-two-tags", { metadata: { tags: ["Spring 2018", "Fall 2018"] } }))).document_id;
    }
    await db.exec(readFileSync(path.join(migrationDir, file), "utf8"));
    if (magazineDocs) {
      const links: Record<string, string | null> = {}, names: Record<string, string | null> = {};
      for (const [key, id] of Object.entries(magazineDocs)) {
        const row = (await db.query<{ issue: string | null; named: string | null }>("SELECT i.name AS issue, d.metadata #>> '{rating,issue}' AS named FROM public.cms_documents d LEFT JOIN public.cms_magazine_issues i ON i.id = d.magazine_issue_id WHERE d.id=$1", [id])).rows[0];
        links[key] = row.issue; names[key] = row.named;
      }
      magazineFixes = { issues: (await db.query<{ name: string; season: string | null; year: number | null; sort_key: number }>("SELECT name, season, year, sort_key FROM public.cms_magazine_issues ORDER BY sort_key DESC, name")).rows, links, names };
    }
    if (upgradeDocumentId) postRetentionUpgrade = await storedImport(upgradeDocumentId);
    if (file.endsWith("_cms_migration_sources.sql") && preservedImportId) postAuxiliaryUpgrade = await storedImport(preservedImportId);
    if (file.endsWith("_cms_web_archive_sources.sql") && preservedImportId) postWebArchiveUpgrade = await storedImport(preservedImportId);
    if (file.endsWith("_cms_foundation.sql")) {
      inheritedHistoryPrivileges = (await db.query<{ table_name: string; can_update: boolean; can_delete: boolean; can_truncate: boolean }>(
        "SELECT relname AS table_name, has_table_privilege('service_role',oid,'UPDATE') AS can_update, has_table_privilege('service_role',oid,'DELETE') AS can_delete, has_table_privilege('service_role',oid,'TRUNCATE') AS can_truncate FROM pg_class WHERE oid IN ('public.cms_source_snapshots'::regclass,'public.cms_document_revisions'::regclass) ORDER BY relname",
      )).rows;
    }
  }
}, 60_000);

beforeEach(async () => {
  await db.exec("RESET ROLE; TRUNCATE public.cms_migration_sources, public.cms_document_revisions, public.cms_source_snapshots, public.cms_documents, public.article_images, public.articles, public.issues, public.cms_magazine_issues CASCADE;");
  await db.exec("SET ROLE service_role;");
});

afterAll(async () => { await db?.close(); });

describe("CMS PostgreSQL transactions", () => {
  it("leaves existing edited documents and their complete history unchanged during the retention upgrade", () => {
    expect(preRetentionUpgrade).toBeDefined();
    expect(postRetentionUpgrade).toEqual(preRetentionUpgrade);
    expect(postAuxiliaryUpgrade).toEqual(preRetentionUpgrade);
    expect(postWebArchiveUpgrade).toEqual(preRetentionUpgrade);
  });

  it("requires review for new public web captures and preserves the original input without publishing", async () => {
    const invalidMetadata: NonNullable<CmsIngestInput["metadata"]>[] = [{}, { review: { required: false, reasons: [] } }, { review: { required: true, reasons: [] } }];
    for (const metadata of invalidMetadata) {
      await expect(ingest(webArchive("public-app:ungated", { metadata }))).rejects.toThrow();
    }
    expect(await count("cms_documents")).toBe(0);
    expect(await count("cms_source_snapshots")).toBe(0);
    expect(await count("cms_document_revisions")).toBe(0);

    const input = webArchive(); // Deliberately includes a source publication flag/date.
    const created = await ingest(input);
    const stored = (await db.query<CmsDocument>("SELECT * FROM public.cms_documents WHERE id=$1", [created.document_id])).rows[0];
    expect(stored).toMatchObject({ source_system: "web_archive", publication_state: "review", published_at: null, revision: 1, metadata: input.metadata });
    const original = (await db.query<{ payload: unknown }>("SELECT payload FROM public.cms_source_snapshots WHERE id=$1", [created.source_snapshot_id])).rows[0].payload;
    const { source_hash: omittedHash, ...expectedPayload } = input;
    expect(omittedHash).toHaveLength(64);
    expect(original).toEqual(expectedPayload);
    await expect(save(created.document_id, 1, { metadata: { review: { required: false, reasons: [] } } })).rejects.toThrow("Review gates cannot be changed");
    await expect(save(created.document_id, 1, { publication_state: "published" })).rejects.toThrow("Publishing is not enabled");
    await expect(db.query("UPDATE public.cms_documents SET publication_state='published' WHERE id=$1", [created.document_id])).rejects.toThrow("requiring review cannot be published");
  });

  it("replays web captures idempotently and records changed-source candidates without replacing editorial work", async () => {
    const input = webArchive();
    const created = await ingest(input);
    expect(await ingest(input)).toEqual({ ...created, action: "unchanged" });
    const edited = await save(created.document_id, 1, { title: "Editor's revised title", body_html: "<p>Editor's revised body.</p>", publication_state: "unpublished" });
    const changed = webArchive(input.source_key, { title: "Later source title", body_html: "<p>Later captured body.</p>", source_payload: { source_url: "https://example.test/observed-source", original: { body: "Later source version" } } });
    const candidate = await ingest(changed);
    expect(candidate).toMatchObject({ action: "candidate", document_id: created.document_id, revision: 2 });
    expect(candidate.source_snapshot_id).not.toBe(created.source_snapshot_id);
    expect(await ingest(changed)).toEqual({ ...candidate, action: "unchanged" });
    const current = (await db.query<{ document: CmsDocument }>("SELECT to_jsonb(d) AS document FROM public.cms_documents d WHERE id=$1", [created.document_id])).rows[0].document;
    expect(current).toEqual(edited);
    expect(current.source_hash).toBe(input.source_hash);
    expect((await db.query<{ payload: { source_payload: unknown } }>("SELECT payload FROM public.cms_source_snapshots WHERE id=$1", [candidate.source_snapshot_id])).rows[0].payload.source_payload).toEqual(changed.source_payload);
    expect(await count("cms_documents")).toBe(1);
    expect(await count("cms_source_snapshots")).toBe(2);
    expect(await count("cms_document_revisions")).toBe(2);
  });

  it("keeps web identities unique across mapped kinds, publication-scoped, and inaccessible to browser roles", async () => {
    const input = webArchive();
    const created = await ingest(input);
    await expect(ingest(webArchive(input.source_key, { kind: "article" }))).rejects.toThrow("cms_documents_web_archive_source_unique");
    const otherPublication = await ingest(webArchive(input.source_key, { brand: "ws" }));
    expect(otherPublication.document_id).not.toBe(created.document_id);
    await ingest(morweb("Posts:existing-wa"));
    const wa = (await db.query<{ result: CmsMigrationInventory }>("SELECT public.cms_migration_inventory('wa') AS result")).rows[0].result;
    const ws = (await db.query<{ result: CmsMigrationInventory }>("SELECT public.cms_migration_inventory('ws') AS result")).rows[0].result;
    expect(wa.documents).toMatchObject({ total: 2, by_source_system: { morweb: 1, print: 0, manual: 0, web_archive: 1 }, review_required: 1 });
    expect(ws.documents).toMatchObject({ total: 1, by_source_system: { morweb: 0, print: 0, manual: 0, web_archive: 1 } });
    const foreignIssue = await issue("review", "ws");
    await expect(ingest(webArchive("public-app:wrong-issue", { issue_uuid: foreignIssue }))).rejects.toThrow("Issue does not belong to document brand");
    await expect(ingest(webArchive("public-app:invalid-brand", { brand: "unknown" as CmsIngestInput["brand"] }))).rejects.toThrow("cms_documents_brand_check");
    expect(await count("cms_documents")).toBe(3);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`RESET ROLE; SET ROLE ${role};`);
      await expect(ingest(webArchive(`public-app:${role}`))).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_migration_inventory('wa')")).rejects.toThrow("permission denied");
    }
  });

  it("retains specialized content types without changing source identity on repeated imports", async () => {
    const kinds: CmsDocumentKind[] = ["glossary_entry", "directory_entry", "collection_entry", "product_review", "legacy_record"];
    for (const kind of kinds) {
      const input = morweb(`Posts:${kind}`, { kind });
      const created = await ingest(input);
      expect((await ingest(input))).toMatchObject({ document_id: created.document_id, action: "unchanged", revision: 1 });
      expect((await db.query<{ kind: string }>("SELECT kind FROM public.cms_documents WHERE id=$1", [created.document_id])).rows[0].kind).toBe(kind);
    }
    await expect(ingest(morweb("Posts:glossary_entry", { kind: "legacy_record" }))).rejects.toThrow("cms_documents_morweb_source_unique");
    expect(await count("cms_documents")).toBe(kinds.length);
    expect(await count("cms_source_snapshots")).toBe(kinds.length);
  });

  it("retains incomplete originals with empty titles and null scores as review items without inventing content", async () => {
    const input = morweb("Posts:incomplete-rating", {
      kind: "rating", title: "", body_html: "",
      metadata: { review: { required: true, reasons: ["missing_title", "missing_body", "invalid_rating_score"] }, rating: { score: null, price: null } },
      source_payload: { title: null, content: "", published: "2", custom_rating_score: "" },
    });
    const created = await ingest(input);
    const doc = (await db.query<CmsDocument>("SELECT * FROM public.cms_documents WHERE id=$1", [created.document_id])).rows[0];
    expect(doc).toMatchObject({ title: "", body_html: "", publication_state: "review", published_at: null, metadata: { rating: { score: null, price: null } } });
    const { source_hash, ...original } = input;
    expect(doc.source_hash).toBe(source_hash);
    expect((await db.query<{ payload: unknown }>("SELECT payload FROM public.cms_source_snapshots WHERE document_id=$1", [created.document_id])).rows[0].payload).toEqual(original);
    const edited = await save(created.document_id, 1, { body_html: "<p>Editorial work in progress.</p>", publication_state: "draft", metadata: { seo: { title: "Pending review" } } });
    expect(edited.metadata.review).toEqual(input.metadata!.review);
    expect(edited.metadata.rating).toEqual({ score: null, price: null });
    expect((await ingest(input)).action).toBe("unchanged");
    const after = (await db.query<CmsDocument>("SELECT * FROM public.cms_documents WHERE id=$1", [created.document_id])).rows[0];
    expect(after).toMatchObject({ body_html: "<p>Editorial work in progress.</p>", publication_state: "draft", revision: 2 });
    expect(await count("cms_source_snapshots")).toBe(1);
  });

  it("keeps review requirements through ordinary saves and rejects attempts to clear or bypass them", async () => {
    const gate = { required: true, reasons: ["page_body_assembly_required"] };
    const created = await ingest(morweb("Pages:pending-template", { kind: "page", body_html: "", metadata: { review: gate } }));
    for (const review of [null, {}, { required: false, reasons: [] }, { required: true, reasons: ["different_reason"] }]) {
      await expect(save(created.document_id, 1, { metadata: { review } })).rejects.toThrow("Review gates cannot be changed");
    }
    await expect(save(created.document_id, 1, { publication_state: "published" })).rejects.toThrow("Publishing is not enabled");
    await expect(db.query("UPDATE public.cms_documents SET publication_state='published' WHERE id=$1", [created.document_id])).rejects.toThrow("requiring review cannot be published");
    await expect(db.query("UPDATE public.cms_documents SET metadata='{}'::jsonb WHERE id=$1", [created.document_id])).rejects.toThrow("Review gates cannot be changed");
    expect(await count("cms_document_revisions")).toBe(1);
    const saved = await save(created.document_id, 1, { metadata: { review: gate, seo: { title: "A page under review" } }, publication_state: "unpublished" });
    expect(saved.metadata.review).toEqual(gate);
    expect(saved.publication_state).toBe("unpublished");
    expect(saved.revision).toBe(2);
  });

  it("rejects malformed review gates and unreviewed missing titles atomically", async () => {
    const invalidReviews: CmsJson[] = [null, [], true, { required: "true", reasons: ["missing_body"] }, { required: true, reasons: [] }, { required: true, reasons: [42] }, { required: true, reasons: ["not a code"] }, { required: true, reasons: ["missing_body"], extra: true }];
    for (const [index, review] of invalidReviews.entries()) {
      await expect(ingest(morweb(`Posts:invalid-review-${index}`, { metadata: { review } }))).rejects.toThrow();
    }
    await expect(ingest(morweb("Posts:missing-title", { title: "" }))).rejects.toThrow("cms_documents_title_check");
    await expect(ingest(morweb("Posts:missing-title-false-gate", { title: "", metadata: { review: { required: false, reasons: [] } } }))).rejects.toThrow("cms_documents_title_check");
    expect(await count("cms_documents")).toBe(0);
    expect(await count("cms_source_snapshots")).toBe(0);
    expect(await count("cms_document_revisions")).toBe(0);
  });

  it("retains a colliding source URL as a separate review record without overwriting its current owner", async () => {
    const publicUrl = "https://whiskyadvocate.com/Shared-Source-Alias";
    const owner = await ingest(morweb("Posts:url-owner", { public_url: publicUrl }));
    const originalOwner = await storedImport(owner.document_id);
    const duplicate = morweb("Posts:url-duplicate", { kind: "legacy_record", public_url: null,
      metadata: { review: { required: true, reasons: ["duplicate_public_url"] }, migration: { original_public_url: publicUrl } },
      source_payload: { id: "url-duplicate", original_public_url: publicUrl },
    });
    const retained = await ingest(duplicate);
    expect(retained.document_id).not.toBe(owner.document_id);
    expect(await storedImport(owner.document_id)).toEqual(originalOwner);
    expect((await db.query<CmsDocument>("SELECT * FROM public.cms_documents WHERE id=$1", [retained.document_id])).rows[0]).toMatchObject({ public_url: null, publication_state: "review", source_key: "Posts:url-duplicate" });
    const snapshot = (await db.query<{ payload: CmsIngestInput }>("SELECT payload FROM public.cms_source_snapshots WHERE document_id=$1", [retained.document_id])).rows[0];
    expect(snapshot.payload.source_payload?.original_public_url).toBe(publicUrl);
    expect(await count("cms_documents")).toBe(2);
  });

  it("admits one issue queue request and rejects overlapping dispatches", async () => {
    const queue = () => db.query<{ result: { id: string; status: string; cms_intake_token: string } }>(
      "SELECT public.cms_queue_issue('wa','2026-11','November 2026','pdfs/inbox/wa-2026-11.pdf',ARRAY[3,4]) AS result",
    );
    const outcomes = await Promise.allSettled([queue(), queue()]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await count("issues")).toBe(1);
    const row = (await db.query<{ id: string; cms_intake_token: string; status: string }>("SELECT id,cms_intake_token,status FROM public.issues")).rows[0];
    expect(row.status).toBe("queued");
    expect(row.cms_intake_token).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("requires the current queue lease when a delayed worker finishes after a retry", async () => {
    const queue = async () => (await db.query<{ result: { id: string; cms_intake_token: string } }>(
      "SELECT public.cms_queue_issue('wa','2026-11','November 2026','pdfs/inbox/wa-2026-11.pdf',ARRAY[3,4]) AS result",
    )).rows[0].result;
    const first = await queue();
    await db.query("UPDATE public.issues SET status='failed' WHERE id=$1", [first.id]);
    const retry = await queue();
    expect(retry.id).toBe(first.id);
    expect(retry.cms_intake_token).not.toBe(first.cms_intake_token);
    await expect(ingestIssue(first.id, [printed(first.id)], first.cms_intake_token)).rejects.toThrow("intake_conflict");
    await expect(ingestIssue(first.id, [printed(first.id)])).rejects.toThrow("intake_conflict");
    expect(await count("cms_documents")).toBe(0);
    await ingestIssue(retry.id, [printed(retry.id)], retry.cms_intake_token);
    expect(await count("cms_documents")).toBe(1);
  });

  it("will not replace a published legacy issue or admit invalid queue input", async () => {
    await db.query("INSERT INTO public.issues(brand,issue_id,issue_label,pdf_key,status) VALUES('wa','2026-11','Existing','original.pdf','published')");
    await expect(db.exec("SELECT public.cms_queue_issue('wa','2026-11','Changed','pdfs/inbox/new.pdf',ARRAY[3,4])")).rejects.toThrow("already active or published");
    await expect(db.exec("SELECT public.cms_queue_issue('wa','2026-12','New','pdfs/inbox/../secrets',ARRAY[3,4])")).rejects.toThrow("Invalid print issue");
    await expect(db.exec("SELECT public.cms_queue_issue('wa','2026-12','New','pdfs/inbox/new.pdf',ARRAY[0])")).rejects.toThrow("Invalid table-of-contents");
    expect(await count("issues")).toBe(1);
    expect((await db.query<{ pdf_key: string }>("SELECT pdf_key FROM public.issues")).rows[0].pdf_key).toBe("original.pdf");
  });

  it("ingests a complete print issue into review without changing the legacy RSS records", async () => {
    const id = await issue();
    const result = await ingestIssue(id, [printed(id, 12), printed(id, 20)]);
    expect(result.documents).toHaveLength(2);
    expect(result.documents.every((item) => item.action === "created")).toBe(true);
    const docs = await db.query<CmsDocument>("SELECT * FROM public.cms_documents");
    expect(docs.rows.every((doc) => doc.publication_state === "review" && doc.published_at === null)).toBe(true);
    const state = (await db.query<{ status: string; stats: Record<string, unknown> }>("SELECT status, stats FROM public.issues WHERE id=$1", [id])).rows[0];
    expect(state).toEqual({ status: "review", stats: { extracted_pages: 20, cms_document_count: 2, review_required: true, warning_count: 2 } });
    expect(await count("articles")).toBe(0);
    expect(await count("cms_document_revisions")).toBe(2);
  });

  it("keeps edited copy, selected media and workflow state when source content changes", async () => {
    const id = await issue();
    const original = printed(id);
    const created = await ingest(original);
    const saved = await save(created.document_id, 1, {
      title: "An editor's headline", body_html: "<p>Carefully edited copy.</p>",
      publication_state: "draft", metadata: { media: [{ s3_key: "editor/lead.jpg" }], seo: { title: "SEO title" } },
    });
    expect(saved.revision).toBe(2);
    expect(saved.metadata.warnings).toEqual(["Check image association"]);
    const candidate = printed(id, 12, { title: "A new extracted title", body_html: "<p>New extraction.</p>" });
    const result = await ingest(candidate);
    expect(result).toMatchObject({ document_id: created.document_id, action: "candidate", revision: 2 });
    expect((await db.query<{ doc: CmsDocument }>("SELECT to_jsonb(d) AS doc FROM public.cms_documents d WHERE id=$1", [created.document_id])).rows[0].doc).toEqual(saved);
    expect((await ingest(candidate)).action).toBe("unchanged");
    expect((await ingest(original)).action).toBe("unchanged");
    expect(await count("cms_source_snapshots")).toBe(2);
    expect(await count("cms_document_revisions")).toBe(2);
  });

  it("preserves stable identities when titles or issue ordering change", async () => {
    const id = await issue();
    const first = await ingestIssue(id, [printed(id, 12), printed(id, 20)]);
    const second = await ingestIssue(id, [printed(id, 20, { title: "Renamed" }), printed(id, 12)]);
    expect(second.documents.map((doc) => doc.document_id).sort()).toEqual(first.documents.map((doc) => doc.document_id).sort());
    expect(await count("cms_documents")).toBe(2);
  });

  it("rolls back every document and the issue state when a batch contains an invalid document", async () => {
    const id = await issue();
    const bad = printed(id, 20, { title: "" });
    await expect(ingestIssue(id, [printed(id, 12), bad])).rejects.toThrow();
    expect(await count("cms_documents")).toBe(0);
    expect(await count("cms_source_snapshots")).toBe(0);
    expect((await db.query<{ status: string }>("SELECT status FROM public.issues WHERE id=$1", [id])).rows[0].status).toBe("processing");
  });

  it("rejects competing saves against the same revision without losing the winning edit", async () => {
    const created = await ingest(morweb());
    const outcomes = await Promise.allSettled([
      save(created.document_id, 1, { title: "First editor" }),
      save(created.document_id, 1, { title: "Second editor" }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toContain("revision_conflict");
    const row = (await db.query<CmsDocument>("SELECT * FROM public.cms_documents WHERE id=$1", [created.document_id])).rows[0];
    expect(row.revision).toBe(2);
    expect(["First editor", "Second editor"]).toContain(row.title);
    expect(await count("cms_document_revisions")).toBe(2);
  });

  it("retains historical publication state and explicit timestamp without publishing print drafts", async () => {
    const created = await ingest(morweb());
    const row = (await db.query<{ doc: CmsDocument }>("SELECT to_jsonb(d) doc FROM public.cms_documents d WHERE id=$1", [created.document_id])).rows[0].doc;
    expect(row.publication_state).toBe("published");
    expect(new Date(row.published_at!).toISOString()).toBe("2025-06-01T14:00:00.000Z");
    expect((await save(created.document_id, 1, { title: "Corrected historical headline", publication_state: "published" })).publication_state).toBe("published");
    const print = await ingest(printed(await issue()));
    await expect(save(print.document_id, 1, { publication_state: "published" })).rejects.toThrow("Publishing is not enabled");
  });

  it("holds URL collisions without replacing either content or historical records", async () => {
    const url = "https://whiskyadvocate.com/An-Existing-Path";
    await ingest(morweb("Posts:100", { public_url: url }));
    await expect(ingest(morweb("Posts:101", { public_url: url }))).rejects.toThrow("cms_documents_public_url_unique");
    expect(await count("cms_documents")).toBe(1);
    expect(await count("cms_source_snapshots")).toBe(1);
    // URL path case is preserved; no blanket lowercasing is applied by SQL.
    await ingest(morweb("Posts:102", { public_url: "https://whiskyadvocate.com/an-existing-path" }));
    expect(await count("cms_documents")).toBe(2);
  });

  it("holds a Morweb content-type remap instead of duplicating the same source record", async () => {
    await ingest(morweb("Posts:123"));
    await expect(ingest(morweb("Posts:123", { kind: "page" }))).rejects.toThrow("cms_documents_morweb_source_unique");
    expect(await count("cms_documents")).toBe(1);
    expect(await count("cms_source_snapshots")).toBe(1);
    // A Page and a Post may share their numeric legacy ID without sharing identity.
    await ingest(morweb("Pages:123", { kind: "page" }));
    expect(await count("cms_documents")).toBe(2);
  });

  it("rejects reused hashes with different payloads and changed identity anchors", async () => {
    const id = await issue();
    const original = printed(id);
    await ingest(original);
    await expect(ingest({ ...original, body_html: "<p>Different content, same claimed hash.</p>" })).rejects.toThrow("source_hash_collision");
    const changed = printed(id, 12, { identity_anchor: { issue_uuid: id, anchor_type: "pdf_page", start_page: 14 } });
    await expect(ingest(changed)).rejects.toThrow("Source identity anchor changed");
    expect(await count("cms_source_snapshots")).toBe(1);
  });

  it("refuses empty/ambiguous print batches, cross-brand issues and published legacy reprocessing", async () => {
    const id = await issue();
    await expect(ingestIssue(id, [])).rejects.toThrow("between 1 and 1000");
    await expect(ingestIssue(id, [printed(id), printed(id)])).rejects.toThrow("Duplicate source identity");
    await expect(ingestIssue(id, [printed(id, 12, { brand: "ws" })])).rejects.toThrow("does not match");
    const publishedId = await issue("published");
    await expect(ingestIssue(publishedId, [printed(publishedId)])).rejects.toThrow("Published legacy issue");
    expect(await count("cms_documents")).toBe(0);
  });

  it("prevents an editor save from changing source identity", async () => {
    const created = await ingest(morweb());
    await expect(save(created.document_id, 1, { source_key: "Posts:999" })).rejects.toThrow("not editable");
    expect(await count("cms_document_revisions")).toBe(1);
  });

  it("keeps source and revision history append-only, including for table owners", async () => {
    await ingest(morweb());
    await expect(db.exec("UPDATE public.cms_source_snapshots SET actor='changed'")).rejects.toThrow("permission denied");
    await db.exec("RESET ROLE");
    await expect(db.exec("UPDATE public.cms_source_snapshots SET actor='changed'")).rejects.toThrow("append-only");
    await expect(db.exec("DELETE FROM public.cms_document_revisions")).rejects.toThrow("append-only");
  });

  it("removes Supabase default destructive history privileges instead of relying only on row triggers", async () => {
    expect(inheritedHistoryPrivileges).toHaveLength(2);
    for (const before of inheritedHistoryPrivileges) {
      expect(before).toMatchObject({ can_update: true, can_delete: true, can_truncate: true });
    }
    await ingest(morweb());
    for (const table of ["cms_source_snapshots", "cms_document_revisions"]) {
      const rights = (await db.query<{ can_select: boolean; can_insert: boolean; can_update: boolean; can_delete: boolean; can_truncate: boolean; can_trigger: boolean }>(
        "SELECT has_table_privilege('service_role',$1,'SELECT') AS can_select, has_table_privilege('service_role',$1,'INSERT') AS can_insert, has_table_privilege('service_role',$1,'UPDATE') AS can_update, has_table_privilege('service_role',$1,'DELETE') AS can_delete, has_table_privilege('service_role',$1,'TRUNCATE') AS can_truncate, has_table_privilege('service_role',$1,'TRIGGER') AS can_trigger",
        [`public.${table}`],
      )).rows[0];
      expect(rights).toEqual({ can_select: true, can_insert: true, can_update: false, can_delete: false, can_truncate: false, can_trigger: false });
      await expect(db.exec(`UPDATE public.${table} SET actor='changed'`)).rejects.toThrow("permission denied");
      await expect(db.exec(`DELETE FROM public.${table}`)).rejects.toThrow("permission denied");
      await expect(db.exec(`TRUNCATE public.${table}`)).rejects.toThrow("permission denied");
      expect(await count(table)).toBe(1);
    }
    const workingRights = (await db.query<{ can_select: boolean; can_insert: boolean; can_update: boolean; can_delete: boolean; can_truncate: boolean }>(
      "SELECT has_table_privilege('service_role','public.cms_documents','SELECT') AS can_select, has_table_privilege('service_role','public.cms_documents','INSERT') AS can_insert, has_table_privilege('service_role','public.cms_documents','UPDATE') AS can_update, has_table_privilege('service_role','public.cms_documents','DELETE') AS can_delete, has_table_privilege('service_role','public.cms_documents','TRUNCATE') AS can_truncate",
    )).rows[0];
    expect(workingRights).toEqual({ can_select: true, can_insert: true, can_update: true, can_delete: false, can_truncate: false });
  });

  it("denies anonymous and ordinary authenticated users direct table and RPC access", async () => {
    await ingest(morweb());
    await db.exec("RESET ROLE");
    const protectedTables = await db.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE relname IN ('cms_documents','cms_source_snapshots','cms_document_revisions')");
    expect(protectedTables.rows).toHaveLength(3);
    expect(protectedTables.rows.every((row) => row.relrowsecurity)).toBe(true);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.exec("SELECT * FROM public.cms_documents")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_ingest_document('{}'::jsonb,'attacker')")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_guard_retained_document()")).rejects.toThrow("permission denied");
      await db.exec("RESET ROLE");
    }
  });
});

describe("Immutable captured migration sources", () => {
  it("preserves source order and exact idempotency inside a bounded batch", async () => {
    const inputs = [auxiliary("Posts:31:version"), auxiliary("Pages:7:context", { source_kind: "page_context" })];
    const batch = () => db.query<{ result: CmsMigrationSourceResult[] }>(
      "SELECT public.cms_ingest_migration_sources_batch($1::jsonb,'test-archiver') AS result", [JSON.stringify(inputs)],
    );
    const created = (await batch()).rows[0].result;
    expect(created.map(item => item.source_key)).toEqual(inputs.map(item => item.source_key));
    expect(created.map(item => item.action)).toEqual(["created", "created"]);
    const repeated = (await batch()).rows[0].result;
    expect(repeated.map(item => item.id)).toEqual(created.map(item => item.id));
    expect(repeated.map(item => item.action)).toEqual(["unchanged", "unchanged"]);
    expect(await count("cms_migration_sources")).toBe(2);
  });

  it("rolls back the whole source batch on conflicting captured data or mixed scope", async () => {
    const original = auxiliary("Posts:42:stable");
    await ingestAuxiliary(original);
    const batch = (rows: unknown[]) => db.query(
      "SELECT public.cms_ingest_migration_sources_batch($1::jsonb,'test-archiver')", [JSON.stringify(rows)],
    );
    await expect(batch([auxiliary("Posts:43:new"), { ...original, payload: { content: "Changed under the same hash" } }])).rejects.toThrow("source_hash_collision");
    expect(await count("cms_migration_sources")).toBe(1);
    await expect(batch([auxiliary("Posts:43:new"), auxiliary("Posts:44:other", { brand: "ws" })])).rejects.toThrow("same publication and archive");
    await expect(batch([auxiliary("Posts:43:new"), auxiliary("Posts:44:other", { archive_sha256: "b".repeat(64) })])).rejects.toThrow("same publication and archive");
    expect(await count("cms_migration_sources")).toBe(1);
  });

  it("rejects oversized source batches and keeps the batch entry point service-only", async () => {
    const batch = (value: unknown) => db.query(
      "SELECT public.cms_ingest_migration_sources_batch($1::jsonb,'test-archiver')", [JSON.stringify(value)],
    );
    await expect(batch({})).rejects.toThrow("must be an array");
    await expect(batch([])).rejects.toThrow("1 to 100 rows");
    await expect(batch(Array.from({ length: 101 }, (_, i) => auxiliary(`Posts:${i}:version`)))).rejects.toThrow("1 to 100 rows");
    await expect(batch([auxiliary("Posts:large:version", { payload: { text: "x".repeat(4_194_304) } })])).rejects.toThrow("4 MiB");
    expect(await count("cms_migration_sources")).toBe(0);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`RESET ROLE; SET ROLE ${role};`);
      await expect(batch([auxiliary()])).rejects.toThrow("permission denied");
    }
  });

  it("returns publication-scoped coverage and page-assembly counts without exposing source payloads", async () => {
    await ingest(morweb("Posts:wa-inventory"));
    await ingest(morweb("Pages:wa-template", { kind: "page", body_html: "", metadata: { review: { required: true, reasons: ["page_body_assembly_required"] } } }));
    await ingest(morweb("Posts:ws-inventory", { brand: "ws", kind: "rating" }));
    await ingestAuxiliary(auxiliary("Posts:wa-inventory"));
    await ingestAuxiliary(auxiliary("Page:wa-context", { source_kind: "page_context", archive_sha256: "b".repeat(64) }));
    await ingestAuxiliary(auxiliary("Posts:ws-inventory", { brand: "ws" }));
    const inventory = (await db.query<{ result: CmsMigrationInventory }>("SELECT public.cms_migration_inventory('wa') AS result")).rows[0].result;
    expect(inventory).toMatchObject({ brand: "wa", documents: {
      total: 2, by_kind: { article: 1, page: 1, rating: 0 }, by_publication_state: { published: 1, review: 1 },
      by_source_system: { morweb: 2, print: 0, manual: 0 }, review_required: 1, pages_awaiting_assembly: 1,
    }, sources: { total: 2, archive_count: 2, by_source_kind: { post_version: 1, page_context: 1, media_file: 0 } } });
    expect(Object.keys(inventory.documents.by_kind).sort()).toEqual([...CMS_DOCUMENT_KINDS].sort());
    expect(Object.keys(inventory.sources.by_source_kind).sort()).toEqual([...CMS_MIGRATION_SOURCE_KINDS].sort());
    expect(JSON.stringify(inventory)).not.toMatch(/inert source text|Original article|wa-template/);
    const empty = (await db.query<{ result: CmsMigrationInventory }>("SELECT public.cms_migration_inventory('ca') AS result")).rows[0].result;
    expect(empty.documents.total).toBe(0);
    expect(Object.values(empty.documents.by_kind).every(n => n === 0)).toBe(true);
    expect(empty.sources.total).toBe(0);
    expect(Object.values(empty.sources.by_source_kind).every(n => n === 0)).toBe(true);
    await expect(db.exec("SELECT public.cms_migration_inventory('unknown')")).rejects.toThrow("supported publication");
  });

  it("preserves every allowed capture type privately, including source parts and inert editor markup", async () => {
    for (const source_kind of CMS_MIGRATION_SOURCE_KINDS) {
      const input = auxiliary(`capture:${source_kind}`, { source_kind, source_sha256: "b".repeat(64) });
      const result = await ingestAuxiliary(input);
      expect(result).toMatchObject({ action: "created", brand: "wa", source_kind, source_key: input.source_key, payload_sha256: input.payload_sha256 });
      expect((await ingestAuxiliary(input))).toEqual({ ...result, action: "unchanged" });
      expect((await db.query<{ payload: unknown; captured_at: null }>("SELECT payload,captured_at FROM public.cms_migration_sources WHERE id=$1", [result.id])).rows[0]).toEqual({ payload: input.payload, captured_at: null });
    }
    expect(await count("cms_migration_sources")).toBe(CMS_MIGRATION_SOURCE_KINDS.length);
    expect(await count("cms_documents")).toBe(0);
    expect(await count("cms_document_revisions")).toBe(0);
  });

  it("keeps prior versions and repeated block IDs in distinct capture contexts without deduplicating away evidence", async () => {
    const older = auxiliary("Posts:42", { payload: { title: "Earlier source", content: "Earlier body" } });
    const latest = auxiliary("Posts:42", { payload: { title: "Latest source", content: "Latest body" } });
    const oldResult = await ingestAuxiliary(older);
    const newResult = await ingestAuxiliary(latest);
    expect(newResult.id).not.toBe(oldResult.id);
    for (const key of ["Page:10:context:A", "Page:20:context:B"]) {
      await ingestAuxiliary(auxiliary(key, { source_kind: "page_context", payload: { Blocks: { "123": { base_id: "5", content: "Shared-looking block" } } } }));
    }
    expect(await count("cms_migration_sources")).toBe(4);
    expect((await db.query<{ payload: unknown }>("SELECT payload FROM public.cms_migration_sources WHERE id=$1", [oldResult.id])).rows[0].payload).toEqual(older.payload);
  });

  it("is idempotent under competing writes and rejects a reused hash with different captured data", async () => {
    const input = auxiliary("capture:stable", { source_sha256: "c".repeat(64), captured_at: "2026-10-29T12:00:00Z" });
    const results = await Promise.all([ingestAuxiliary(input), ingestAuxiliary(input)]);
    expect(results.map(result => result.action).sort()).toEqual(["created", "unchanged"]);
    expect(results[0].id).toBe(results[1].id);
    for (const changed of [
      { ...input, payload: { content: "Different payload claiming the same digest" } },
      { ...input, source_sha256: "d".repeat(64) },
      { ...input, captured_at: "2026-10-29T12:00:01Z" },
    ]) await expect(ingestAuxiliary(changed)).rejects.toThrow("source_hash_collision");
    expect(await count("cms_migration_sources")).toBe(1);
  });

  it("requires a content-only source kind, a source digest for split parts, and explicit capture timezones", async () => {
    await expect(ingestAuxiliary({ ...auxiliary(), source_kind: "user_credentials" } as unknown as CmsMigrationSourceInput)).rejects.toThrow("cms_migration_sources_source_kind_check");
    await expect(ingestAuxiliary(auxiliary("capture:part", { source_kind: "source_part" }))).rejects.toThrow("check constraint");
    await expect(ingestAuxiliary(auxiliary("capture:local-time", { captured_at: "2026-10-29 12:00:00" }))).rejects.toThrow("explicit timezone");
    expect(await count("cms_migration_sources")).toBe(0);
  });

  it("rejects oversized and deeply nested payloads before storing any partial archive row", async () => {
    await expect(ingestAuxiliary(auxiliary("capture:too-many-bytes", { payload: { text: "x".repeat(2_097_152) } }))).rejects.toThrow("exceeds 2 MiB");
    await expect(ingestAuxiliary(auxiliary("capture:too-many-nodes", { payload: Array.from({ length: 100_000 }, () => null) }))).rejects.toThrow("100000 value nodes");
    let nested: CmsJson[] = [null];
    for (let depth = 1; depth < 64; depth++) nested = [nested];
    await expect(ingestAuxiliary(auxiliary("capture:too-deep", { payload: nested }))).rejects.toThrow("64 nesting levels");
    expect(await count("cms_migration_sources")).toBe(0);
  });

  it("denies browser access and every service-role mutation except append-only insertion", async () => {
    const created = await ingestAuxiliary(auxiliary());
    const rights = (await db.query<Record<string, boolean>>(
      "SELECT has_table_privilege('service_role','public.cms_migration_sources','SELECT') AS can_select,has_table_privilege('service_role','public.cms_migration_sources','INSERT') AS can_insert,has_table_privilege('service_role','public.cms_migration_sources','UPDATE') AS can_update,has_table_privilege('service_role','public.cms_migration_sources','DELETE') AS can_delete,has_table_privilege('service_role','public.cms_migration_sources','TRUNCATE') AS can_truncate,has_table_privilege('service_role','public.cms_migration_sources','TRIGGER') AS can_trigger",
    )).rows[0];
    expect(rights).toEqual({ can_select: true, can_insert: true, can_update: false, can_delete: false, can_truncate: false, can_trigger: false });
    for (const sql of ["UPDATE public.cms_migration_sources SET actor='changed'", "DELETE FROM public.cms_migration_sources", "TRUNCATE public.cms_migration_sources"]) {
      await expect(db.exec(sql)).rejects.toThrow("permission denied");
    }
    await db.exec("RESET ROLE");
    await expect(db.exec("UPDATE public.cms_migration_sources SET actor='changed'")).rejects.toThrow("append-only");
    await expect(db.exec("DELETE FROM public.cms_migration_sources")).rejects.toThrow("append-only");
    expect((await db.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid='public.cms_migration_sources'::regclass")).rows[0].relrowsecurity).toBe(true);
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.exec("SELECT * FROM public.cms_migration_sources")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_ingest_migration_source('{}'::jsonb,'caller')")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_migration_inventory('wa')")).rejects.toThrow("permission denied");
      await db.exec("RESET ROLE");
    }
    expect((await db.query<{ id: string }>("SELECT id FROM public.cms_migration_sources")).rows[0].id).toBe(created.id);
  });
});

describe("publishing from the workspace", () => {
  async function publish(id: string, revision: number, at: string | null = null) {
    return (await db.query<{ result: CmsDocument }>("SELECT public.cms_publish_document($1::uuid,$2::integer,$3::timestamptz,'editor@example.test') AS result", [id, revision, at])).rows[0].result;
  }
  async function unpublish(id: string, revision: number) {
    return (await db.query<{ result: CmsDocument }>("SELECT public.cms_unpublish_document($1::uuid,$2::integer,'editor@example.test') AS result", [id, revision])).rows[0].result;
  }
  async function draft(key: string, title: string) {
    const created = await ingest(morweb(key, { title, publication_state: "draft", published_at: null }));
    return created.document_id;
  }

  it("publishes a draft with a slug from its headline, a publish time and a 'publish' revision", async () => {
    const id = await draft("Posts:pub-1", "A Bourbon Worth the Wait!");
    const published = await publish(id, 1);
    expect(published).toMatchObject({ publication_state: "published", slug: "a-bourbon-worth-the-wait", revision: 2 });
    expect(published.published_at).toBeTruthy();
    const reasons = (await db.query<{ reason: string }>("SELECT reason FROM public.cms_document_revisions WHERE document_id=$1 ORDER BY revision", [id])).rows.map(r => r.reason);
    expect(reasons[reasons.length - 1]).toBe("publish");
    // Ordinary saves still cannot publish: everything goes through the checked step.
    const other = await draft("Posts:pub-2", "Another story");
    await expect(save(other, 1, { publication_state: "published" })).rejects.toThrow("Publishing is not enabled");
  });

  it("keeps slugs unique, schedules a future time, and refuses stale versions and empty stories", async () => {
    const first = await draft("Posts:pub-3", "Same Headline");
    const second = await draft("Posts:pub-4", "Same Headline");
    expect((await publish(first, 1)).slug).toBe("same-headline");
    const later = new Date(Date.now() + 3 * 864e5).toISOString();
    const scheduled = await publish(second, 1, later);
    expect(scheduled.slug).toBe("same-headline-2");
    expect(new Date(scheduled.published_at as string).toISOString()).toBe(later);
    // A scheduled story is not in the public list until its time.
    const listed = (await db.query<{ id: string }>("SELECT id FROM public.cms_public_documents('wa','article',NULL,100,NULL)")).rows.map(r => r.id);
    expect(listed).toContain(first);
    expect(listed).not.toContain(second);
    await expect(publish(first, 1)).rejects.toThrow("revision_conflict");
    const empty = await ingest(morweb("Posts:pub-5", { title: "No text yet", body_html: "<p> </p>", publication_state: "draft", published_at: null }));
    await expect(publish(empty.document_id, 1)).rejects.toThrow("Before publishing, add the story text");
  });

  it("unpublishes with an 'unpublish' revision and keeps the first publish time when it goes back up", async () => {
    const id = await draft("Posts:pub-6", "Down and Back");
    const up = await publish(id, 1, "2026-10-01T15:00:00Z");
    const down = await unpublish(id, up.revision);
    expect(down).toMatchObject({ publication_state: "unpublished", revision: up.revision + 1 });
    expect(down.metadata.unpublished_at).toBeTruthy();
    await expect(unpublish(id, down.revision)).rejects.toThrow("not published");
    const again = await publish(id, down.revision);
    expect(new Date(again.published_at as string).toISOString()).toBe("2026-10-01T15:00:00.000Z");
    expect(again.metadata.unpublished_at).toBeUndefined();
  });

  it("keeps a migrated story's slug exactly, dots included, and still makes one from the headline when there is none", async () => {
    const mixed = await ingest(morweb("Posts:keep-1", { title: "Forty Creek", slug: "Forty-Creek-Three-Grain-Twentieth-Anniversary-40", publication_state: "draft", published_at: null }));
    expect((await publish(mixed.document_id, 1)).slug).toBe("Forty-Creek-Three-Grain-Twentieth-Anniversary-40");
    const dotted = await ingest(morweb("Posts:keep-2", { title: "Macallan record", slug: "Blockbuster-Macallan-Bottle-Sells-for-2.7-million", publication_state: "draft", published_at: null }));
    expect((await publish(dotted.document_id, 1)).slug).toBe("Blockbuster-Macallan-Bottle-Sells-for-2.7-million");
    const underscore = await ingest(morweb("Posts:keep-3", { title: "Glenmorangie", slug: "Glenmorangie-25-Year-Old_Pommard-Wine-Cask-Finish", publication_state: "draft", published_at: null }));
    expect((await publish(underscore.document_id, 1)).slug).toBe("Glenmorangie-25-Year-Old_Pommard-Wine-Cask-Finish");
    const empty = await draft("Posts:keep-4", "Made From The Headline");
    expect((await publish(empty, 1)).slug).toBe("made-from-the-headline");
    const invalid = await ingest(morweb("Posts:keep-5", { title: "Spaces", slug: "Has Spaces In It", publication_state: "draft", published_at: null }));
    expect((await publish(invalid.document_id, 1)).slug).toBe("has-spaces-in-it");
  });

  it("still gives a kept slug that another story has a -2", async () => {
    const first = await ingest(morweb("Posts:keep-6", { title: "One", slug: "Rye-Whiskeys-to-Try", publication_state: "draft", published_at: null }));
    expect((await publish(first.document_id, 1)).slug).toBe("Rye-Whiskeys-to-Try");
    const second = await ingest(morweb("Posts:keep-7", { title: "Two", slug: "rye-whiskeys-to-try", publication_state: "draft", published_at: null }));
    expect((await publish(second.document_id, 1)).slug).toBe("rye-whiskeys-to-try-2");
  });

  it("keeps a slug whose fixed-target redirect row points at the story itself", async () => {
    await db.exec("RESET ROLE; INSERT INTO public.cms_redirects (brand, legacy_host, legacy_path, target_path, status, source) VALUES ('wa','whiskyadvocate.com','/Foo-Story','/wa/Foo-Story',301,'import'), ('wa','whiskyadvocate.com','/Bar-Story','/Bar-Story/',301,'import'), ('wa','whiskyadvocate.com','/Baz-Story','/wa/Somewhere-Else',301,'import'); SET ROLE service_role;");
    const foo = await ingest(morweb("Posts:keep-8", { title: "Foo", slug: "Foo-Story", publication_state: "draft", published_at: null }));
    expect((await publish(foo.document_id, 1)).slug).toBe("Foo-Story");
    const bar = await ingest(morweb("Posts:keep-9", { title: "Bar", slug: "Bar-Story", publication_state: "draft", published_at: null }));
    expect((await publish(bar.document_id, 1)).slug).toBe("Bar-Story");
    // An old address that sends readers somewhere else is still taken.
    const baz = await ingest(morweb("Posts:keep-10", { title: "Baz", slug: "Baz-Story", publication_state: "draft", published_at: null }));
    expect((await publish(baz.document_id, 1)).slug).toBe("Baz-Story-2");
  });

  it("never keeps a slug that a site file, a feed or an app prefix would shadow at the root", async () => {
    const cases: [string, string][] = [["feed.xml", "feed-xml"], ["stories.html", "stories-html"], ["robots.txt", "robots-txt"], ["cms", "cms-2"], ["Login", "Login-2"], ["wa", "wa-2"], ["fonts", "fonts-2"], ["img", "img-2"]];
    for (const [index, [slug, expected]] of cases.entries()) {
      const created = await ingest(morweb(`Posts:reserved-${index}`, { title: `Reserved ${index}`, slug, publication_state: "draft", published_at: null }));
      expect((await publish(created.document_id, 1)).slug).toBe(expected);
    }
  });

  it("is closed to browser roles", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.exec("SELECT public.cms_publish_document(gen_random_uuid(),1,NULL,'x')")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_unpublish_document(gen_random_uuid(),1,'x')")).rejects.toThrow("permission denied");
      await expect(db.exec("SELECT public.cms_publish_issue(gen_random_uuid(),NULL,'x')")).rejects.toThrow("permission denied");
      await db.exec("RESET ROLE");
    }
  });

  it("publishes ratings, glossary, directory and collection entries, and a rating needs a score", async () => {
    const rating = await ingest(morweb("Posts:rate-1", { kind: "rating", title: "Springbank 10", body_html: "<p>Smoke and orchard fruit.</p>", publication_state: "draft", published_at: null, metadata: { rating: { score: 93 } } }));
    expect((await publish(rating.document_id, 1)).publication_state).toBe("published");
    const bare = await ingest(morweb("Posts:rate-2", { kind: "rating", title: "No score", body_html: "<p>A note.</p>", publication_state: "draft", published_at: null, metadata: { rating: { score: null } } }));
    await expect(publish(bare.document_id, 1)).rejects.toThrow("a score");
    const note = await ingest(morweb("Posts:rate-3", { kind: "product_review", title: "A cigar", body_html: "<p></p>", publication_state: "draft", published_at: null, metadata: { rating: { score: 90 } } }));
    await expect(publish(note.document_id, 1)).rejects.toThrow("the tasting note");
    for (const [key, kind] of [["Posts:gloss-1", "glossary_entry"], ["Posts:dir-1", "directory_entry"], ["Posts:col-1", "collection_entry"]] as const) {
      const created = await ingest(morweb(key, { kind, title: key, body_html: "<p>The entry.</p>", publication_state: "draft", published_at: null }));
      const published = await publish(created.document_id, 1);
      expect(published).toMatchObject({ kind, publication_state: "published" });
    }
    const emptyEntry = await ingest(morweb("Posts:gloss-2", { kind: "glossary_entry", title: "Empty", body_html: "<p> </p>", publication_state: "draft", published_at: null }));
    await expect(publish(emptyEntry.document_id, 1)).rejects.toThrow("the entry text");
  });

  it("publishes every ready document in an issue and holds the ones that still need review", async () => {
    const id = await issue("review");
    const ready = await ingest(printed(id, 4, { title: "Ready story", metadata: {} }));
    const rated = await ingest(morweb("Posts:issue-rate", { kind: "rating", title: "Issue bottle", body_html: "<p>Honey and oak.</p>", publication_state: "draft", published_at: null, issue_uuid: id, metadata: { rating: { score: 94 } } }));
    const held = await ingest(webArchive("public-app:issue:held", { title: "Held entry", issue_uuid: id, body_html: "<p>Captured.</p>", publication_state: "draft", published_at: null }));
    const live = await ingest(morweb("Posts:issue-live", { title: "Already live", issue_uuid: id, publication_state: "published", published_at: "2026-01-01T15:00:00Z" }));
    // An editor took this one down on purpose: publishing the issue must not bring it back.
    const takenDown = await ingest(morweb("Posts:issue-down", { title: "Taken down", issue_uuid: id, publication_state: "published", published_at: "2026-01-02T15:00:00Z" }));
    await db.query("SELECT public.cms_unpublish_document($1::uuid,$2::integer,'editor@example.test')", [takenDown.document_id, 1]);
    const later = new Date(Date.now() + 2 * 864e5).toISOString();
    const result = (await db.query<{ result: { published: number; already: number; unpublished: number; skipped: { id: string; title: string }[]; published_ids: string[] } }>(
      "SELECT public.cms_publish_issue($1::uuid,$2::timestamptz,'editor@example.test') AS result", [id, later],
    )).rows[0].result;
    expect(result.published).toBe(2);
    expect(result.already).toBe(1);
    expect(result.unpublished).toBe(1);
    expect(result.published_ids).toEqual(expect.arrayContaining([ready.document_id, rated.document_id]));
    expect(result.skipped.map(row => row.id)).toEqual([held.document_id]);
    expect(result.skipped[0].title).toBe("Held entry");
    const states = (await db.query<{ id: string; publication_state: string; published_at: string }>(
      "SELECT id, publication_state, published_at FROM public.cms_documents WHERE issue_uuid=$1", [id],
    )).rows;
    const byId = Object.fromEntries(states.map(row => [row.id, row]));
    expect(byId[ready.document_id].publication_state).toBe("published");
    expect(new Date(byId[rated.document_id].published_at).toISOString()).toBe(later);
    expect(byId[held.document_id].publication_state).not.toBe("published");
    expect(byId[live.document_id].publication_state).toBe("published");
    expect(byId[takenDown.document_id].publication_state).toBe("unpublished");
    expect(result.published_ids).not.toContain(takenDown.document_id);
    expect((await db.query<{ status: string }>("SELECT status FROM public.issues WHERE id=$1", [id])).rows[0].status).toBe("review");
    const preparing = await issue("processing");
    await expect(db.query("SELECT public.cms_publish_issue($1::uuid,NULL,'editor@example.test')", [preparing])).rejects.toThrow("not ready to publish");
  });
});

describe("legacy redirects across hosts", () => {
  it("answers the www host with the rows stored for the bare domain", async () => {
    await db.exec("RESET ROLE; DELETE FROM public.cms_redirects WHERE legacy_path='/old-story-www'; SET ROLE service_role;");
    await db.exec("INSERT INTO public.cms_redirects (brand, legacy_host, legacy_path, target_path, status, source) VALUES ('wa','whiskyadvocate.com','/old-story-www','/wa/old-story-www',301,'import')");
    for (const host of ["whiskyadvocate.com", "www.whiskyadvocate.com", "WWW.WhiskyAdvocate.com"]) {
      const row = (await db.query<{ target_path: string }>("SELECT target_path FROM public.cms_resolve_redirect('/old-story-www', $1)", [host])).rows[0];
      expect(row?.target_path).toBe("/wa/old-story-www");
    }
    expect((await db.query("SELECT * FROM public.cms_resolve_redirect('/old-story-www', 'winespectator.com')")).rows).toHaveLength(0);
  });
});

describe("magazine issues", () => {
  it("stays out of the public list until a linked rating is live", async () => {
    const created = (await db.query<{ result: { id: string } }>("SELECT public.cms_save_magazine_issue('wa', NULL, 'Spring 2027', 'Spring', 2027, NULL, '', 'The spring buying guide', '', '', 'editor@example.test') AS result")).rows[0].result;
    const rating = await ingest(morweb("Posts:spring-2027-bottle", { kind: "rating", title: "A spring bottle, 46%", body_html: "<p>Citrus and pepper.</p>", publication_state: "draft", published_at: null, metadata: { rating: { score: 91, issue: "Spring 2027", category: "Tequila Blanco", abv: 46 } } }));
    await db.query("UPDATE public.cms_documents SET magazine_issue_id=$1 WHERE id=$2", [created.id, rating.document_id]);
    expect((await db.query("SELECT name FROM public.cms_public_magazine_issues('wa') WHERE name='Spring 2027'")).rows).toHaveLength(0);
    await db.query("SELECT public.cms_publish_document($1::uuid,$2::integer,NULL,'editor@example.test')", [rating.document_id, rating.revision]);
    expect((await db.query("SELECT name FROM public.cms_public_magazine_issues('wa') WHERE name='Spring 2027'")).rows).toHaveLength(1);
    expect((await db.query<{ name: string }>("SELECT name FROM public.cms_styles WHERE brand='wa' AND family='agave'")).rows.map(row => row.name)).toContain("Mezcal");
  });
});

describe("magazine issue fixes", () => {
  const issue = async (name: string, season: string | null = null, year: number | null = null, extra: Partial<Record<"cover" | "digital", string>> = {}) =>
    (await db.query<{ result: { id: string; name: string } }>("SELECT public.cms_save_magazine_issue('wa', NULL, $1, $2, $3, NULL, $4, '', '', $5, 'editor@example.test') AS result", [name, season, year, extra.cover ?? "", extra.digital ?? ""])).rows[0].result;

  it("folds the misspelled issues into the real ones and orders Winter as the year's last issue", () => {
    expect(magazineFixes.issues.map(row => row.name)).toEqual(["Winter 2025", "Fall 2025", "Fall 2023", "Winter 2022", "Summer 2017"]);
    expect(magazineFixes.issues.find(row => row.name === "Winter 2022")).toMatchObject({ season: "Winter", year: 2022, sort_key: 20224 });
    expect(magazineFixes.links).toMatchObject({ typo: "Fall 2023", year: "Winter 2022", spaced: "Winter 2025" });
    expect(magazineFixes.names).toMatchObject({ typo: "Fall 2023", year: "Winter 2022", spaced: "Winter 2025" });
  });

  it("puts a story tagged with one season and year in that issue, and leaves a story with two alone", () => {
    expect(magazineFixes.links.story).toBe("Summer 2017");
    expect(magazineFixes.links.twoTags).toBeNull();
  });

  it("names an issue from its season and year, refuses duplicates and bad links, and renames it on its reviews", async () => {
    const spring = await issue("", "spring", 2027);
    expect(spring.name).toBe("Spring 2027");
    await expect(issue("spring 2027")).rejects.toThrow("There is already an issue called spring 2027");
    await expect(issue("Summer 2027", "Summer", 2027, { digital: "javascript:alert(1)" })).rejects.toThrow("digital edition must be an https link");
    await expect(issue("Summer 2027", "Summer", 2027, { cover: "http://example.com/a.jpg" })).rejects.toThrow("cover image must be an https link");
    const rating = await ingest(morweb("Posts:rename", { kind: "rating", title: "A bottle", metadata: { rating: { score: 92, issue: "Spring 2027" } } }));
    expect((await db.query<{ name: string }>("SELECT i.name FROM public.cms_documents d JOIN public.cms_magazine_issues i ON i.id=d.magazine_issue_id WHERE d.id=$1", [rating.document_id])).rows[0].name).toBe("Spring 2027");
    await db.query("SELECT public.cms_save_magazine_issue('wa', $1, 'Spring 2027 Buying Guide', 'Spring', 2027, NULL, '', '', '', '', 'editor@example.test')", [spring.id]);
    expect((await db.query<{ named: string }>("SELECT metadata #>> '{rating,issue}' AS named FROM public.cms_documents WHERE id=$1", [rating.document_id])).rows[0].named).toBe("Spring 2027 Buying Guide");
  });

  it("moves a document between issues with a revision, and keeps a review's issue name in step", async () => {
    const fall = await issue("", "Fall", 2026), winter = await issue("", "Winter", 2026);
    const rating = await ingest(morweb("Posts:move", { kind: "rating", title: "A bottle", metadata: { rating: { score: 90 } } }));
    const moved = (await db.query<{ result: CmsDocument & { magazine_issue_id: string } }>("SELECT public.cms_set_document_magazine_issue($1::uuid, $2, $3::uuid, 'editor@example.test') AS result", [rating.document_id, rating.revision, fall.id])).rows[0].result;
    expect(moved.magazine_issue_id).toBe(fall.id);
    expect((moved.metadata.rating as CmsJsonObject).issue).toBe("Fall 2026");
    expect(moved.revision).toBe(rating.revision + 1);
    expect((await db.query<{ reason: string }>("SELECT reason FROM public.cms_document_revisions WHERE document_id=$1 ORDER BY revision DESC LIMIT 1", [rating.document_id])).rows[0].reason).toBe("issue");
    await expect(db.query("SELECT public.cms_set_document_magazine_issue($1::uuid, $2, $3::uuid, 'editor@example.test')", [rating.document_id, rating.revision, winter.id])).rejects.toThrow("revision_conflict");
    const cleared = (await db.query<{ result: CmsDocument & { magazine_issue_id: string | null } }>("SELECT public.cms_set_document_magazine_issue($1::uuid, $2, NULL, 'editor@example.test') AS result", [rating.document_id, moved.revision])).rows[0].result;
    expect(cleared.magazine_issue_id).toBeNull();
    expect((cleared.metadata.rating as CmsJsonObject).issue).toBeUndefined();
    await db.exec("RESET ROLE; INSERT INTO public.cms_magazine_issues (brand,name,slug) VALUES ('ws','Fall 2026','fall-2026'); SET ROLE service_role;");
    const other = (await db.query<{ id: string }>("SELECT id FROM public.cms_magazine_issues WHERE brand='ws'")).rows[0].id;
    await expect(db.query("SELECT public.cms_set_document_magazine_issue($1::uuid, $2, $3::uuid, 'editor@example.test')", [rating.document_id, cleared.revision, other])).rejects.toThrow("same publication");
  });

  it("lists issues newest first with counts, and publicly only once a review or story is live", async () => {
    const fall = await issue("", "Fall", 2026), winter = await issue("", "Winter", 2026), spring = await issue("", "Spring", 2026);
    await ingest(morweb("Posts:live-story", { metadata: { tags: ["Winter 2026"] } }));
    const story = (await db.query<{ id: string }>("SELECT id FROM public.cms_documents WHERE source_key='Posts:live-story'")).rows[0].id;
    await db.query("UPDATE public.cms_documents SET magazine_issue_id=$1 WHERE id=$2", [winter.id, story]);
    await ingest(morweb("Posts:fall-draft", { kind: "rating", title: "Draft", publication_state: "draft", published_at: null, metadata: { rating: { score: 90, issue: "Fall 2026" } } }));
    const summaries = (await db.query<{ name: string; ratings: number; stories: number; live_stories: number }>("SELECT name, ratings::int, stories::int, live_stories::int FROM public.cms_magazine_issue_summaries(ARRAY['wa'])")).rows;
    expect(summaries.map(row => row.name)).toEqual(["Winter 2026", "Fall 2026", "Spring 2026"]);
    expect(summaries[0]).toMatchObject({ stories: 1, live_stories: 1 });
    expect(summaries[1]).toMatchObject({ ratings: 1 });
    const live = (await db.query<{ name: string; stories: number }>("SELECT name, stories::int FROM public.cms_public_magazine_issues('wa')")).rows;
    expect(live).toEqual([{ name: "Winter 2026", stories: 1 }]);
    expect([fall.id, spring.id]).toHaveLength(2);
  });

  it("takes a spreadsheet review with blank cells into its issue, and a second import of the row updates it", async () => {
    const spring = await issue("", "Spring", 2027);
    const row = { brand: "wa", kind: "rating", source_system: "manual", source_key: "review-csv:abc", title: "Ardbeg 10 year old, 46%", byline: "", excerpt: "", body_html: "<p>Peat.</p>", publication_state: "review",
      metadata: { rating: { score: null, price: null, abv: 46, category: "", producer: "", taster: "", issue: "Spring 2027" }, review: { required: true, reasons: ["review_spreadsheet_import"] } }, source_payload: { line: 2 } };
    const first = (await db.query<{ result: CmsIngestResult }>("SELECT public.cms_ingest_document($1::jsonb, 'editor@example.test') AS result", [JSON.stringify({ ...row, source_hash: "1".repeat(64) })])).rows[0].result;
    expect(first.action).toBe("created");
    expect((await db.query<{ magazine_issue_id: string }>("SELECT magazine_issue_id FROM public.cms_documents WHERE id=$1", [first.document_id])).rows[0].magazine_issue_id).toBe(spring.id);
    const again = (await db.query<{ result: CmsIngestResult }>("SELECT public.cms_ingest_document($1::jsonb, 'editor@example.test') AS result", [JSON.stringify({ ...row, body_html: "<p>Peat and lemon.</p>", source_hash: "2".repeat(64) })])).rows[0].result;
    expect(again.document_id).toBe(first.document_id);
    expect(await count("cms_documents")).toBe(1);
  });

  it("links a print candidate to the magazine issue named like its print issue", async () => {
    const winter = await issue("", "Winter", 2026);
    await db.exec("RESET ROLE; INSERT INTO public.issues (id, brand, issue_id, issue_label, pdf_key) VALUES ('11111111-2222-4333-8444-555555555555','wa','2026-winter','Winter 2026','wa/winter-2026.pdf'); SET ROLE service_role;");
    const doc = await ingest(morweb("Posts:print-candidate", { kind: "rating", title: "From print", issue_uuid: "11111111-2222-4333-8444-555555555555", metadata: { rating: { score: 88 } } }));
    const row = (await db.query<{ magazine_issue_id: string; named: string }>("SELECT magazine_issue_id, metadata #>> '{rating,issue}' AS named FROM public.cms_documents WHERE id=$1", [doc.document_id])).rows[0];
    expect(row).toEqual({ magazine_issue_id: winter.id, named: "Winter 2026" });
  });
});

describe("publishing a magazine issue", () => {
  it("publishes or schedules every ready story and review, and leaves flagged, incomplete and taken-down ones", async () => {
    const winter = (await db.query<{ result: { id: string } }>("SELECT public.cms_save_magazine_issue('wa', NULL, '', 'Winter', 2026, NULL, '', '', '', '', 'editor@example.test') AS result")).rows[0].result;
    const rating = (key: string, state: string, rating: CmsJsonObject, extra: CmsJsonObject = {}) =>
      ingest(morweb(`Posts:${key}`, { kind: "rating", title: key, publication_state: state as CmsIngestInput["publication_state"], published_at: state === "published" ? "2026-01-01T00:00:00Z" : null, metadata: { rating: { issue: "Winter 2026", ...rating }, ...extra } }));
    const ready = await rating("ready", "draft", { score: 93 });
    await rating("flagged", "review", { score: 91 }, { review: { required: true, reasons: ["review_spreadsheet_import"] } });
    await rating("no-score", "draft", {});
    await rating("taken-down", "unpublished", { score: 88 });
    await rating("live", "published", { score: 90 });

    const counts = async () => (await db.query<{ ready: number; held: number; scheduled: number }>("SELECT ready::int, held::int, scheduled::int FROM public.cms_magazine_issue_summaries(ARRAY['wa']) WHERE id=$1", [winter.id])).rows[0];
    expect(await counts()).toEqual({ ready: 2, held: 1, scheduled: 0 });

    const later = new Date(Date.now() + 86_400_000).toISOString();
    const result = (await db.query<{ result: { name: string; published: number; already: number; unpublished: number; published_ids: string[]; skipped: { title: string; reason: string }[] } }>(
      "SELECT public.cms_publish_magazine_issue($1::uuid, $2::timestamptz, 'editor@example.test') AS result", [winter.id, later])).rows[0].result;
    expect(result).toMatchObject({ name: "Winter 2026", published: 1, already: 1, unpublished: 1, published_ids: [ready.document_id] });
    expect(result.skipped.map(item => item.title).sort()).toEqual(["flagged", "no-score"]);
    expect(result.skipped.find(item => item.title === "flagged")?.reason).toMatch(/requiring review/);
    expect(result.skipped.find(item => item.title === "no-score")?.reason).toMatch(/score/);
    expect(await counts()).toEqual({ ready: 1, held: 1, scheduled: 1 });
    expect((await db.query("SELECT name FROM public.cms_public_magazine_issues('wa') WHERE id=$1", [winter.id])).rows).toHaveLength(1);
    expect((await db.query<{ state: string }>("SELECT publication_state AS state FROM public.cms_documents WHERE source_key='Posts:taken-down'")).rows[0].state).toBe("unpublished");

    await expect(db.query("SELECT public.cms_publish_magazine_issue(gen_random_uuid(), NULL, 'editor@example.test')")).rejects.toThrow("Issue not found");
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.exec("SELECT public.cms_publish_magazine_issue(gen_random_uuid(),NULL,'x')")).rejects.toThrow("permission denied");
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE service_role");
  });
});
