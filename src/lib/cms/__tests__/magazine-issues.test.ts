import { beforeEach, describe, expect, it, vi } from "vitest";
import { CmsError } from "../access";

const mocks = vi.hoisted(() => ({ requireCmsUser: vi.fn(), cmsDb: vi.fn(), getCmsDocument: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../auth-server", () => ({ requireCmsUser: mocks.requireCmsUser }));
vi.mock("../db", async (original) => ({ ...(await original<typeof import("../db")>()), cmsDb: mocks.cmsDb }));
vi.mock("../documents-server", () => ({ getCmsDocument: mocks.getCmsDocument }));

import { GET as listIssues, POST as createIssue } from "@/app/api/cms/magazine-issues/route";
import { PATCH as editIssue } from "@/app/api/cms/magazine-issues/[id]/route";
import { PUT as setDocumentIssue } from "@/app/api/cms/documents/[id]/magazine-issue/route";
import { POST as importReviews } from "@/app/api/cms/reviews/import/route";
import { GET as exportRatings } from "@/app/api/cms/ratings/export/route";
import { POST as publishIssue } from "@/app/api/cms/magazine-issues/[id]/publish/route";
import { magazineIssueFields } from "../magazine";

const issueId = "e400788c-3282-4077-a993-4f31b8251111";
const documentId = "c400788c-3282-4077-a993-4f31b8251111";
const editor = { id: "verified-editor", email: "editor@example.test", role: "editor", brands: ["wa"] };
const request = (path: string, method = "GET", body?: unknown, origin = "https://cms.example") => new Request(`https://cms.example${path}`, {
  method, headers: { Origin: origin, "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const summary = { id: issueId, brand: "wa", name: "Spring 2027", slug: "spring-2027", season: "Spring", year: 2027, sort_key: 20271, blurb: null, ratings: "3", stories: 1, live_ratings: "1", live_stories: 0, scheduled: 1 };
const empty = { name: "", season: null, year: null, on_sale: null, cover_url: "", blurb: "", collage_url: "", digital_url: "" };

let rpc: ReturnType<typeof vi.fn>;
let issueRow: { id: string; brand: string } | null;

beforeEach(() => {
  vi.resetAllMocks();
  issueRow = { id: issueId, brand: "wa" };
  rpc = vi.fn(async (name: string) => {
    if (name === "cms_magazine_issue_summaries") return { data: [summary], error: null };
    if (name === "cms_save_magazine_issue") return { data: { id: issueId }, error: null };
    if (name === "cms_ingest_document") return { data: { action: "created", document_id: documentId }, error: null };
    if (name === "cms_publish_magazine_issue") return { data: { issue_id: issueId, name: "Spring 2027", published: 2, already: 1, unpublished: 0, published_ids: [documentId], skipped: [{ id: "x", title: "Held", reason: "A document requiring review cannot be published" }] }, error: null };
    if (name === "cms_set_document_magazine_issue") return { data: { id: documentId, body_html: "<p>Note.</p>", magazine_issue_id: issueId }, error: null };
    return { data: null, error: { code: "PGRST202" } };
  });
  const lookup = { select: vi.fn(() => lookup), eq: vi.fn(() => lookup), in: vi.fn(() => lookup), maybeSingle: vi.fn(async () => ({ data: issueRow && { ...issueRow, name: "Spring 2027" }, error: null })) };
  mocks.cmsDb.mockReturnValue({ rpc, from: vi.fn(() => lookup) });
  mocks.requireCmsUser.mockResolvedValue(editor);
  mocks.getCmsDocument.mockResolvedValue({ id: documentId, brand: "wa" });
});

describe("magazine issue routes", () => {
  it("lists the editor's issues with numeric counts and never another publication's", async () => {
    const response = await listIssues(request("/api/cms/magazine-issues?brand=wa"));
    expect(response.status).toBe(200);
    expect((await response.json()).issues).toEqual([expect.objectContaining({ name: "Spring 2027", ratings: 3, live_ratings: 1, blurb: "" })]);
    expect(rpc).toHaveBeenCalledWith("cms_magazine_issue_summaries", { p_brands: ["wa"] });
    expect((await listIssues(request("/api/cms/magazine-issues?brand=ws"))).status).toBe(403);
  });

  it("creates an issue from the CMS only, for a publication the editor has", async () => {
    const response = await createIssue(request("/api/cms/magazine-issues", "POST", { brand: "wa", season: "spring", year: "2027" }));
    expect(response.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("cms_save_magazine_issue", expect.objectContaining({ p_brand: "wa", p_id: null, p_name: "", p_season: "Spring", p_year: 2027, p_actor: "verified-editor" }));
    expect((await createIssue(request("/api/cms/magazine-issues", "POST", { brand: "ws", name: "X" }))).status).toBe(403);
    expect((await createIssue(request("/api/cms/magazine-issues", "POST", { brand: "wa", name: "X" }, "https://elsewhere.example"))).status).toBe(403);
    expect((await createIssue(request("/api/cms/magazine-issues", "POST", { brand: "wa", season: "Autumn" }))).status).toBe(422);
  });

  it("passes the database's reason on, so an editor sees why an issue was refused", async () => {
    rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "22023", message: "There is already an issue called Spring 2027" } }));
    const response = await createIssue(request("/api/cms/magazine-issues", "POST", { brand: "wa", name: "spring 2027" }));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("There is already an issue called Spring 2027.");
  });

  it("edits an issue only within the editor's publications", async () => {
    const response = await editIssue(request(`/api/cms/magazine-issues/${issueId}`, "PATCH", { name: "Spring 2027", blurb: "New blurb" }), { params: Promise.resolve({ id: issueId }) });
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("cms_save_magazine_issue", expect.objectContaining({ p_id: issueId, p_brand: "wa", p_blurb: "New blurb" }));
    issueRow = null;
    expect((await editIssue(request(`/api/cms/magazine-issues/${issueId}`, "PATCH", { name: "x" }), { params: Promise.resolve({ id: issueId }) })).status).toBe(404);
    expect((await editIssue(request("/api/cms/magazine-issues/nope", "PATCH", { name: "x" }), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
  });

  it("moves a document into an issue with the version the editor opened", async () => {
    const context = () => ({ params: Promise.resolve({ id: documentId }) });
    const response = await setDocumentIssue(request(`/api/cms/documents/${documentId}/magazine-issue`, "PUT", { expected_revision: 4, issue_id: issueId }), context());
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("cms_set_document_magazine_issue", { p_document_id: documentId, p_expected_revision: 4, p_issue_id: issueId, p_actor: "verified-editor" });
    expect((await setDocumentIssue(request(`/api/cms/documents/${documentId}/magazine-issue`, "PUT", { issue_id: issueId }), context())).status).toBe(422);
    expect((await setDocumentIssue(request(`/api/cms/documents/${documentId}/magazine-issue`, "PUT", { expected_revision: 4, issue_id: "Spring 2027" }), context())).status).toBe(422);
    rpc.mockImplementationOnce(async () => ({ data: null, error: { code: "40001", message: "revision_conflict: reload the document before saving" } }));
    expect((await setDocumentIssue(request(`/api/cms/documents/${documentId}/magazine-issue`, "PUT", { expected_revision: 3, issue_id: null }), context())).status).toBe(409);
    mocks.getCmsDocument.mockRejectedValueOnce(new CmsError(404, "Document not found."));
    expect((await setDocumentIssue(request(`/api/cms/documents/${documentId}/magazine-issue`, "PUT", { expected_revision: 4, issue_id: null }), context())).status).toBe(404);
  });
});

describe("review spreadsheet import", () => {
  const sheet = 'title,score,abv,note\n"Ardbeg 10 year old, 46%",94,,"Peat,\nlemon"\nBad,910,40,\n';

  it("previews without writing, and names the rows to fix", async () => {
    const response = await importReviews(request("/api/cms/reviews/import", "POST", { brand: "wa", csv: sheet, magazine_issue_id: issueId }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.rows).toEqual([expect.objectContaining({ title: "Ardbeg 10 year old, 46%", score: 94, abv: 46 })]);
    expect(body.errors).toEqual(['Row 4 (Bad): check the score "910".']);
    expect(body.issue).toMatchObject({ id: issueId, name: "Spring 2027" });
    expect(rpc).not.toHaveBeenCalledWith("cms_ingest_document", expect.anything());
  });

  it("imports the rows into the issue as held drafts with a key that a second import reuses", async () => {
    const response = await importReviews(request("/api/cms/reviews/import", "POST", { brand: "wa", csv: sheet, magazine_issue_id: issueId, confirm: true }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: 1, updated: 0 });
    const document = rpc.mock.calls.find(call => call[0] === "cms_ingest_document")![1].p_document;
    expect(document).toMatchObject({ kind: "rating", publication_state: "review", body_html: "<p>Peat,<br>lemon</p>", metadata: { rating: { score: 94, abv: 46, issue: "Spring 2027" }, review: { required: true, reasons: ["review_spreadsheet_import"] } } });
    await importReviews(request("/api/cms/reviews/import", "POST", { brand: "wa", csv: sheet, magazine_issue_id: issueId, confirm: true }));
    const keys = rpc.mock.calls.filter(call => call[0] === "cms_ingest_document").map(call => call[1].p_document.source_key);
    expect(keys[0]).toBe(keys[1]);
  });

  it("refuses another publication's issue and another publication", async () => {
    issueRow = null;
    expect((await importReviews(request("/api/cms/reviews/import", "POST", { brand: "wa", csv: sheet, magazine_issue_id: issueId }))).status).toBe(422);
    expect((await importReviews(request("/api/cms/reviews/import", "POST", { brand: "ws", csv: sheet }))).status).toBe(403);
  });
});

describe("magazineIssueFields", () => {
  it("normalizes season, year and empty values, and refuses bad ones", () => {
    expect(magazineIssueFields({ name: " Spring 2027 ", season: "spring", year: "2027", on_sale: "" })).toEqual({ ...empty, name: "Spring 2027", season: "Spring", year: 2027 });
    expect(() => magazineIssueFields({ year: "27" })).toThrow("four digits");
    expect(() => magazineIssueFields({ on_sale: "March 3" })).toThrow("Use a date");
    expect(() => magazineIssueFields({ blurb: 5 })).toThrow("must be text");
  });
});

describe("ratings export", () => {
  it("pages through every rating, filters by issue in the query and quotes formula-like text", async () => {
    const all = Array.from({ length: 2500 }, (_, index) => ({ id: `r${index}`, title: index === 0 ? "=HYPERLINK(\"x\")" : `Bottle ${index}`, slug: `bottle-${index}`, public_url: null, published_at: null, publication_state: "published", metadata: { rating: { score: 90, issue: "Spring 2027", category: "Bourbon" } } }));
    const ranges: [number, number][] = [];
    const filters: unknown[][] = [];
    const listing = {
      select: vi.fn(() => listing), in: vi.fn(() => listing), order: vi.fn(() => listing),
      eq: vi.fn((...args: unknown[]) => { filters.push(args); return listing; }),
      maybeSingle: vi.fn(async () => ({ data: { name: "Spring 2027" }, error: null })),
      range: vi.fn(async (from: number, to: number) => { ranges.push([from, to]); return { data: all.slice(from, to + 1), error: null }; }),
    };
    mocks.cmsDb.mockReturnValue({ rpc, from: vi.fn(() => listing) });
    const response = await exportRatings(request(`/api/cms/ratings/export?brand=wa&magazine_issue=${issueId}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("ratings-spring-2027.csv");
    const lines = (await response.text()).trim().split("\r\n");
    expect(lines).toHaveLength(2501);
    expect(lines[1].startsWith(`"'=HYPERLINK(""x"")"`)).toBe(true);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(filters).toContainEqual(["magazine_issue_id", issueId]);
    expect((await exportRatings(request("/api/cms/ratings/export?brand=ws"))).status).toBe(403);
    expect((await exportRatings(request("/api/cms/ratings/export?brand=wa&magazine_issue=nope"))).status).toBe(422);
  });
});

describe("publishing a magazine issue", () => {
  it("publishes now or at a time, for an issue of the editor's publication only", async () => {
    const response = await publishIssue(request(`/api/cms/magazine-issues/${issueId}/publish`, "POST", {}), { params: Promise.resolve({ id: issueId }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ issue_id: issueId, name: "Spring 2027", published: 2, already: 1, unpublished: 0, skipped: [expect.objectContaining({ title: "Held" })] });
    expect(rpc).toHaveBeenCalledWith("cms_publish_magazine_issue", { p_issue_id: issueId, p_publish_at: null, p_actor: "verified-editor" });

    const at = "2026-12-15T15:00:00.000Z";
    await publishIssue(request(`/api/cms/magazine-issues/${issueId}/publish`, "POST", { publish_at: at }), { params: Promise.resolve({ id: issueId }) });
    expect(rpc).toHaveBeenLastCalledWith("cms_publish_magazine_issue", expect.objectContaining({ p_publish_at: at }));

    expect((await publishIssue(request(`/api/cms/magazine-issues/${issueId}/publish`, "POST", { publish_at: "soon" }), { params: Promise.resolve({ id: issueId }) })).status).toBe(422);
    expect((await publishIssue(request(`/api/cms/magazine-issues/${issueId}/publish`, "POST", {}, "https://elsewhere.example"), { params: Promise.resolve({ id: issueId }) })).status).toBe(403);
    issueRow = null;
    expect((await publishIssue(request(`/api/cms/magazine-issues/${issueId}/publish`, "POST", {}), { params: Promise.resolve({ id: issueId }) })).status).toBe(404);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
