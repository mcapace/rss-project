import { after } from "next/server";
import { cmsDb } from "@/lib/cms/db";
import type { CmsDocument } from "@/lib/cms/types";
import { embeddingsConfigured, refreshDocumentEmbeddings } from "./embeddings";

/** After a whole issue publishes, refresh each document's search embedding once the response has gone. */
export function refreshEmbeddingsAfter(ids: unknown) {
  const list = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  if (!embeddingsConfigured() || !list.length) return;
  after(async () => {
    for (const documentId of list) {
      const { data: saved } = await cmsDb().from("cms_documents").select("*").eq("id", documentId).maybeSingle();
      if (!saved) continue;
      await refreshDocumentEmbeddings(cmsDb(), saved as CmsDocument).catch(failure => console.error(`Embedding refresh failed for ${documentId}:`, failure instanceof Error ? failure.message : failure));
    }
  });
}
