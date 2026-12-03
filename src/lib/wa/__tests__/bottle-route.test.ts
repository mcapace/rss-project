import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ send: vi.fn(), getSignedUrl: vi.fn() }));
vi.mock("@aws-sdk/client-s3", async (original) => ({
  ...(await original<typeof import("@aws-sdk/client-s3")>()),
  S3Client: class { send = mocks.send; },
}));
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: mocks.getSignedUrl }));

import { GET } from "@/app/api/wa/bottle/[slug]/route";

const get = (slug: string) => GET(new Request(`https://wa.test/api/wa/bottle/${slug}?v=abc`), { params: Promise.resolve({ slug }) });

beforeEach(() => {
  vi.resetAllMocks();
  process.env.S3_BUCKET = "test-bucket";
  mocks.getSignedUrl.mockResolvedValue("https://signed.example.test/shot.webp");
});

describe("/api/wa/bottle", () => {
  it("sends a stored shot on to its signed link", async () => {
    mocks.send.mockResolvedValue({ ContentLength: 23870 });
    const response = await get("Oban-14-43");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://signed.example.test/shot.webp");
  });

  it("answers 404 for a shot an editor removed (an empty file) and for none at all", async () => {
    mocks.send.mockResolvedValue({ ContentLength: 0 });
    expect((await get("Oban-14-43")).status).toBe(404);
    mocks.send.mockRejectedValue(Object.assign(new Error("Not Found"), { name: "NotFound" }));
    expect((await get("Oban-14-43")).status).toBe(404);
    expect(mocks.getSignedUrl).not.toHaveBeenCalled();
  });
});
