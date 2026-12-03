import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CmsDocument } from "../types";

const mocks = vi.hoisted(() => ({ requireCmsUser: vi.fn(), cmsDb: vi.fn(), getS3Client: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../auth-server", () => ({ requireCmsUser: mocks.requireCmsUser }));
vi.mock("../db", async (original) => ({ ...(await original<typeof import("../db")>()), cmsDb: mocks.cmsDb }));
vi.mock("@/lib/s3", () => ({ getS3Client: mocks.getS3Client }));

import { DELETE, POST } from "@/app/api/cms/documents/[id]/bottle-shot/route";

const id = "c400788c-3282-4077-a993-4f31b8251111";
const editor = { id: "verified-editor", email: "editor@example.test", role: "editor", brands: ["wa"] };
const context = () => ({ params: Promise.resolve({ id }) });
const rating: CmsDocument = {
  id, brand: "wa", kind: "rating", source_system: "manual", source_key: "rating:oban", source_hash: "a".repeat(64), body_json: null,
  identity_anchor: {}, title: "Oban 14, 43%", byline: "", body_html: "<p>Note.</p>", excerpt: "", slug: "Oban-14-43", public_url: null,
  publication_state: "published", published_at: "2026-12-01T12:00:00Z", issue_uuid: null, metadata: { legacy_media: { thumb_file: "/files/galleries/oban.png" } },
  revision: 3, created_at: "2026-12-01T12:00:00Z", updated_at: "2026-12-01T12:00:00Z",
};

let doc: CmsDocument;
let sent: { name: string; input: Record<string, unknown> }[];
let manifest: () => Promise<unknown>;
let rpc: ReturnType<typeof vi.fn>;

async function bottleOnWhite() {
  const svg = `<svg width="200" height="300" xmlns="http://www.w3.org/2000/svg"><rect x="70" y="30" width="60" height="240" fill="#1c3a1c"/></svg>`;
  return sharp({ create: { width: 200, height: 300, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
}

function post(form: FormData) {
  return POST(new Request(`https://cms.example/api/cms/documents/${id}/bottle-shot`, { method: "POST", headers: { Origin: "https://cms.example" }, body: form }), context());
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env.S3_BUCKET = "test-bucket";
  doc = structuredClone(rating);
  sent = [];
  manifest = async () => ({ Body: { transformToString: async () => JSON.stringify({ "Ardbeg-10": { key: "public/bottles/wa/Ardbeg-10.webp" } }) } });
  mocks.getS3Client.mockReturnValue({
    send: vi.fn(async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      return command.constructor.name === "GetObjectCommand" ? manifest() : {};
    }),
  });
  rpc = vi.fn(async (_name: string, args: { p_patch: { metadata: Record<string, unknown> } }) => ({ data: { ...doc, revision: doc.revision + 1, metadata: { ...doc.metadata, ...args.p_patch.metadata } }, error: null }));
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in"]) query[method] = vi.fn(() => query);
  query.maybeSingle = vi.fn(async () => ({ data: doc, error: null }));
  mocks.cmsDb.mockReturnValue({ from: vi.fn(() => query), rpc });
  mocks.requireCmsUser.mockResolvedValue(editor);
});

describe("bottle photo route", () => {
  it("draws the standard shot, stores it under the slug, keeps the manifest and records the photo", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(await bottleOnWhite())], "oban.png", { type: "image/png" }));
    form.set("expected_revision", "3");
    const response = await post(form);
    expect(response.status).toBe(200);
    const body = await response.json() as { document: CmsDocument; preview: string };
    const shot = sent.find(item => item.name === "PutObjectCommand" && item.input.Key === "public/bottles/wa/Oban-14-43.webp");
    expect(shot?.input.ContentType).toBe("image/webp");
    expect((await sharp(shot?.input.Body as Buffer).metadata()).width).toBe(480);
    const written = sent.find(item => item.name === "PutObjectCommand" && item.input.Key === "public/bottles/wa/manifest.json");
    expect(Object.keys(JSON.parse(written?.input.Body as string))).toEqual(["Ardbeg-10", "Oban-14-43"]);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_expected_revision: 3, p_actor: "verified-editor", p_patch: { metadata: { bottle_shot: { key: "public/bottles/wa/Oban-14-43.webp" } } } });
    expect(body.preview).toMatch(/^\/api\/wa\/bottle\/Oban-14-43\?v=/);
  });

  it("never replaces a manifest it could not read", async () => {
    manifest = async () => { throw Object.assign(new Error("Access Denied"), { name: "AccessDenied" }); };
    const form = new FormData();
    form.set("file", new File([new Uint8Array(await bottleOnWhite())], "oban.png", { type: "image/png" }));
    form.set("expected_revision", "3");
    expect((await post(form)).status).toBe(200);
    expect(sent.some(item => item.name === "PutObjectCommand" && item.input.Key === "public/bottles/wa/manifest.json")).toBe(false);
  });

  it("refuses a stale version and a document that is not a rating before touching storage", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(await bottleOnWhite())], "oban.png", { type: "image/png" }));
    form.set("expected_revision", "2");
    expect((await post(form)).status).toBe(409);
    doc = { ...doc, kind: "article" };
    form.set("expected_revision", "3");
    expect((await post(form)).status).toBe(422);
    expect(sent).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks a signed-out caller to sign in before reading anything they sent", async () => {
    const { CmsError } = await import("../access");
    mocks.requireCmsUser.mockRejectedValue(new CmsError(401, "Please sign in to the CMS.", "sign_in_required"));
    const response = await POST(new Request(`https://cms.example/api/cms/documents/${id}/bottle-shot`, { method: "POST", headers: { Origin: "https://cms.example" } }), context());
    expect(response.status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("removes the photo and records that, so the legacy photograph is not shown again", async () => {
    const response = await DELETE(new Request(`https://cms.example/api/cms/documents/${id}/bottle-shot?expected_revision=3`, { method: "DELETE", headers: { Origin: "https://cms.example" } }), context());
    expect(response.status).toBe(200);
    expect(sent[0]).toMatchObject({ name: "PutObjectCommand", input: { Key: "public/bottles/wa/Oban-14-43.webp" } });
    expect((sent[0].input.Body as Buffer).length).toBe(0);
    expect(sent.some(item => item.name === "DeleteObjectCommand")).toBe(false);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_patch: { metadata: { bottle_shot: { removed: true } } } });
    expect((await response.json() as { preview: unknown }).preview).toBeNull();
  });
});
