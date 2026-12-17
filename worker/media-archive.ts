export type ArchiveEnv = {
 DB: D1Database;
 MEDIA_ARCHIVE?: R2Bucket;
 OMNI_VIDEO_URL?: string;
 OMNI_VIDEO_TOKEN?: string;
};

export type MediaOutputMetadata = {
 id?: unknown;
 size_bytes?: unknown;
 sha256?: unknown;
 [key: string]: unknown;
};

function archiveObjectKey(ownerUid: string, outputId: string): string {
 return "users/" + encodeURIComponent(ownerUid) + "/outputs/" + outputId + ".mp4";
}

/**
 * Copies a completed, owner-scoped MP4 from the private GPU service into R2.
 * The deterministic key makes retries safe after a Worker or D1 failure.
 */
export async function archiveMediaOutput(
 env: ArchiveEnv,
 ownerUid: string,
 metadata: MediaOutputMetadata
): Promise<"archived" | "not_configured"> {
 if (!env.MEDIA_ARCHIVE) return "not_configured";
 const base = env.OMNI_VIDEO_URL?.replace(/\/+$/, "");
 if (!base || !env.OMNI_VIDEO_TOKEN || !base.startsWith("https://")) {
  throw new Error("Private OMNI Media service is not configured for archival.");
 }
 if (typeof metadata.id !== "string" || !/^[a-f0-9]{32}$/i.test(metadata.id)) {
  throw new Error("Media output has an invalid identifier.");
 }
 const outputId = metadata.id;
 const key = archiveObjectKey(ownerUid, outputId);
 const source = await fetch(base + "/v1/media/outputs/" + encodeURIComponent(outputId) + "/content", {
  headers: {
   "Authorization": "Bearer " + env.OMNI_VIDEO_TOKEN,
   "X-OMNI-User-ID": ownerUid
  },
  signal: AbortSignal.timeout(240000)
 });
 if (!source.ok || !source.body) {
  throw new Error("The completed MP4 could not be read from the private media service.");
 }
 const sha256 = typeof metadata.sha256 === "string" && /^[a-f0-9]{64}$/i.test(metadata.sha256)
  ? metadata.sha256.toLowerCase() : "";
 const sizeBytes = typeof metadata.size_bytes === "number" && Number.isSafeInteger(metadata.size_bytes) && metadata.size_bytes > 0
  ? metadata.size_bytes : 0;
 if (!sha256 || !sizeBytes) throw new Error("The MP4 is missing valid size or SHA-256 metadata; it cannot be archived safely.");
 const stored = await env.MEDIA_ARCHIVE.put(key, source.body, {
  httpMetadata: { contentType: "video/mp4" },
  customMetadata: { owner_uid: ownerUid, output_id: outputId, sha256, size_bytes: String(sizeBytes) }
 });
 if (stored.size !== sizeBytes) throw new Error("R2 archive size does not match the validated MP4 size.");
 await env.DB.prepare(
  "INSERT INTO media_archive(owner_uid,output_id,object_key,sha256,size_bytes,content_type) VALUES(?,?,?,?,?,'video/mp4') ON CONFLICT(owner_uid,output_id) DO UPDATE SET object_key=excluded.object_key,sha256=excluded.sha256,size_bytes=excluded.size_bytes,content_type=excluded.content_type"
 ).bind(ownerUid, outputId, key, sha256, sizeBytes).run();
 return "archived";
}

export async function getArchivedMediaResponse(
 env: ArchiveEnv,
 ownerUid: string,
 outputId: string
): Promise<Response | null> {
 if (!env.MEDIA_ARCHIVE || !/^[a-f0-9]{32}$/i.test(outputId)) return null;
 const record = await env.DB.prepare(
  "SELECT object_key,size_bytes,sha256 FROM media_archive WHERE owner_uid=? AND output_id=?"
 ).bind(ownerUid, outputId).first<{object_key:string;size_bytes:number;sha256:string}>();
 if (!record) return null;
 const object = await env.MEDIA_ARCHIVE.get(record.object_key);
 if (!object || object.customMetadata?.owner_uid !== ownerUid || object.customMetadata?.output_id !== outputId) return null;
 if (record.sha256 && object.customMetadata?.sha256 !== record.sha256) return null;
 if (record.size_bytes > 0 && object.size !== record.size_bytes) return null;
 return new Response(object.body, {
  status: 200,
  headers: {
   "Content-Type": "video/mp4",
   "Content-Disposition": 'attachment; filename="omni-' + outputId + '.mp4"',
   "Content-Length": String(object.size),
   "ETag": object.httpEtag,
   "Cache-Control": "private, no-store",
   "X-Content-Type-Options": "nosniff",
   "X-OMNI-Archive": "r2"
  }
 });
}

export async function getMediaArchiveStatus(
 env: ArchiveEnv,
 ownerUid: string,
 outputId: string
): Promise<"archived" | "local_only" | "not_configured"> {
 if (!env.MEDIA_ARCHIVE) return "not_configured";
 const row = await env.DB.prepare(
  "SELECT 1 AS found FROM media_archive WHERE owner_uid=? AND output_id=?"
 ).bind(ownerUid, outputId).first<{found:number}>();
 return row ? "archived" : "local_only";
}
