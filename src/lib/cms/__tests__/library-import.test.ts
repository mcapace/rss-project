import { describe, expect, it } from "vitest";
import { catalogFromMediaItem, libraryFile, registerLibraryImage, sniffImageType } from "../library-import";

const SHA = "a".repeat(64);

describe("library rows for new images", () => {
  it("stores a content-addressed copy in the New images gallery", () => {
    const built = libraryFile({
      brand: "wa", fileName: "photos/Ardbeg 10.jpg", mime: "image/jpeg", sourceUrl: "https://whiskyadvocate.com/img/ardbeg.jpg",
      s3Key: `cms/legacy/wa/${SHA}.jpg`, bytes: 1200, alt: "Ardbeg 10",
    }, "2026-12-02T00:00:00.000Z");
    expect(built?.gallery).toMatchObject({ source_gallery_id: "cms-imported", title: "New images" });
    expect(built?.file).toMatchObject({
      status: "stored", sha256: SHA, s3_key: `cms/legacy/wa/${SHA}.jpg`, file_name: "Ardbeg 10.jpg", source_file_id: SHA, stored_at: "2026-12-02T00:00:00.000Z",
    });
  });

  it("keeps an old-site address pending until the file is copied", () => {
    const built = libraryFile({ brand: "wa", fileName: "lead.jpg", mime: "image/jpeg", sourceUrl: "https://whiskyadvocate.com/lead.jpg" });
    expect(built?.file.status).toBe("pending");
    expect(built?.file.sha256).toBeNull();
    expect(built?.file.s3_key).toBeNull();
  });

  it("refuses a file stored under another publication", () => {
    expect(libraryFile({ brand: "wa", fileName: "x.jpg", mime: "image/jpeg", sourceUrl: "https://example.test/x.jpg", s3Key: `cms/legacy/ws/${SHA}.jpg` })?.file.status).toBe("pending");
  });

  it("reads a story image and a lead image", () => {
    expect(catalogFromMediaItem("wa", { sha256: SHA, s3_key: `cms/legacy/wa/${SHA}.jpg`, file: "bottle.jpg" })?.s3Key).toContain(SHA);
    expect(catalogFromMediaItem("wa", { url: "https://whiskyadvocate.com/hero.jpg" })?.sourceUrl).toBe("https://whiskyadvocate.com/hero.jpg");
    expect(catalogFromMediaItem("wa", { caption: "no file" })).toBeNull();
  });

  it("recognizes the common image types from their first bytes", () => {
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0]))).toBe("image/jpeg");
    expect(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
  });
});

describe("registering a library image", () => {
  function db(existing: { source_file_id: string }[] = []) {
    const upserts: string[] = [];
    return {
      upserts,
      client: {
        from(table: string) {
          return {
            select() { return { eq() { return { eq() { return { limit: async () => ({ data: existing, error: null }) }; } }; } }; },
            upsert: async () => { upserts.push(table); return { error: null }; },
          };
        },
      },
    };
  }

  it("inserts the gallery and the file when the hash is new", async () => {
    const { client, upserts } = db();
    const result = await registerLibraryImage(client, { brand: "wa", fileName: "bottle.jpg", mime: "image/jpeg", sourceUrl: "cms://uploads/" + SHA, s3Key: `cms/legacy/wa/${SHA}.jpg`, bytes: 10 });
    expect(result).toMatchObject({ registered: true, reason: "stored", id: SHA });
    expect(upserts).toEqual(["cms_media_galleries", "cms_media_files"]);
  });

  it("leaves a file that is already in the library", async () => {
    const { client, upserts } = db([{ source_file_id: "old" }]);
    const result = await registerLibraryImage(client, { brand: "wa", fileName: "bottle.jpg", mime: "image/jpeg", sourceUrl: "cms://uploads/" + SHA, s3Key: `cms/legacy/wa/${SHA}.jpg` });
    expect(result).toMatchObject({ registered: false, reason: "already in the library", id: "old" });
    expect(upserts).toEqual([]);
  });
});
