/**
 * Content uploads for the TMA Content Engine (2026-12-07).
 *
 * Rony (content role) logs in at /content with his own login, picks TKD or
 * Kickboxing, and uploads clips straight from his phone to the droplet at
 * media.tmatkd.com (tusd, resumable). The droplet never decides who may upload:
 * tusd calls this site's hook, which checks a short-lived upload token we issued.
 *
 *   Staff login     POST /api/staff/login  { username, password }  -> tma_staff cookie
 *                   GET  /api/staff/me,  POST /api/staff/logout
 *   Upload token    POST /api/content/upload-token   (content role or admin)
 *   tusd hook       POST /api/content/tus-hook?k=<ZP_INGEST_TOKEN>  (droplet only)
 *   Batch done      POST /api/content/batch-done     -> Telegram ping
 *   Recent clips    GET  /api/content/clips
 *
 * Passwords live only in env (RONY_PASSWORD); nothing here hardcodes one.
 */
import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { parse as parseCookie } from "cookie";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { ENV } from "./_core/env";
import { getSessionCookieOptions } from "./_core/cookies";
import { adminEmailFromRequest } from "./admin-auth";
import { sendTelegramMessage } from "./telegram";

export const CONTENT_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS contentClips (" +
  "id INT AUTO_INCREMENT PRIMARY KEY, " +
  "uploadId VARCHAR(100) NOT NULL, " +
  "batchId VARCHAR(40) NULL, " +
  "filePath VARCHAR(500) NULL, " +
  "fileName VARCHAR(255) NULL, " +
  "sizeBytes BIGINT NULL, " +
  "program VARCHAR(20) NOT NULL, " +
  "note TEXT NULL, " +
  "uploader VARCHAR(60) NOT NULL, " +
  "status VARCHAR(20) NOT NULL DEFAULT 'uploaded', " +
  "createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
  "UNIQUE KEY cc_upload_uniq (uploadId), " +
  "INDEX cc_created_idx (createdAt))";

// Added after first deploy (idempotent, run on boot from migrate.ts).
export const CONTENT_COLUMN_SQL: { name: string; sql: string }[] = [
  { name: "contentClips.sha256", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS sha256 VARCHAR(64) NULL" },
  { name: "contentClips.durationSec", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS durationSec DECIMAL(8,2) NULL" },
  { name: "contentClips.tagsJson", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS tagsJson TEXT NULL" },
  { name: "contentClips.aiDescription", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS aiDescription TEXT NULL" },
  { name: "contentClips.transcript", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS transcript TEXT NULL" },
  { name: "contentClips.checkReason", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS checkReason VARCHAR(400) NULL" },
  { name: "contentClips.analyzedAt", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS analyzedAt DATETIME NULL" },
  { name: "contentClips.title", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS title VARCHAR(160) NULL" },
  { name: "contentClips.titleSource", sql: "ALTER TABLE contentClips ADD COLUMN IF NOT EXISTS titleSource VARCHAR(10) NULL" },
];

const STAFF_COOKIE = "tma_staff";
const STAFF_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PROGRAMS = new Set(["tkd", "kickboxing"]);

// username (lowercase) -> display name, role, env var holding the password
const STAFF: Record<string, { name: string; role: "content"; passwordEnv: string }> = {
  rony: { name: "Rony", role: "content", passwordEnv: "RONY_PASSWORD" },
};

function secret(): string {
  return ENV.cookieSecret || "tma-staff-dev-only-not-secret";
}
function sign(payload: string): string {
  const b64 = Buffer.from(payload).toString("base64url");
  const sig = crypto.createHmac("sha256", secret()).update(b64).digest("base64url");
  return `${b64}.${sig}`;
}
function verify(token: string | undefined | null): string[] | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const b64 = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(crypto.createHmac("sha256", secret()).update(b64).digest("base64url"));
  if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) return null;
  const parts = Buffer.from(b64, "base64url").toString("utf8").split("|");
  const exp = Number(parts[parts.length - 1]);
  if (!exp || Date.now() > exp) return null;
  return parts;
}
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Who is using the content page: a staff login (Rony) or an admin. */
function contentUser(req: Request): { name: string; role: string } | null {
  const admin = adminEmailFromRequest(req);
  if (admin) return { name: admin, role: "admin" };
  try {
    const cookies = parseCookie(req.headers.cookie ?? "");
    const parts = verify(cookies[STAFF_COOKIE]);
    if (parts && parts[0] === "staff") return { name: parts[1], role: parts[2] };
  } catch { /* fall through */ }
  return null;
}

function hookSecretOk(req: Request): boolean {
  const want = process.env.ZP_INGEST_TOKEN || "";
  const got = String(req.query.k ?? "");
  return !!want && !!got && safeEqual(want, got);
}

export function registerContentRoutes(app: Express): void {
  app.post("/api/staff/login", (req: Request, res: Response) => {
    const username = String(req.body?.username ?? "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");
    const u = STAFF[username];
    const want = u ? process.env[u.passwordEnv] || "" : "";
    if (!u || !want || !password || !safeEqual(want, password)) {
      return res.status(401).json({ ok: false, error: "Wrong username or password" });
    }
    const exp = Date.now() + STAFF_MAX_AGE_MS;
    res.cookie(STAFF_COOKIE, sign(`staff|${u.name}|${u.role}|${exp}`), { ...getSessionCookieOptions(req), maxAge: STAFF_MAX_AGE_MS });
    res.json({ ok: true, name: u.name, role: u.role });
  });

  app.post("/api/staff/logout", (req: Request, res: Response) => {
    res.clearCookie(STAFF_COOKIE, getSessionCookieOptions(req));
    res.json({ ok: true });
  });

  app.get("/api/staff/me", (req: Request, res: Response) => {
    const u = contentUser(req);
    if (!u) return res.status(401).json({ ok: false });
    res.json({ ok: true, ...u });
  });

  // Short-lived token the phone attaches to each upload (tus metadata).
  app.post("/api/content/upload-token", (req: Request, res: Response) => {
    const u = contentUser(req);
    if (!u) return res.status(401).json({ ok: false });
    const exp = Date.now() + 6 * 60 * 60 * 1000;
    res.json({ ok: true, token: sign(`upload|${u.name}|${exp}`), endpoint: "https://media.tmatkd.com/files/" });
  });

  // tusd v2 HTTP hook. pre-create: allow or reject. post-finish: record the clip.
  app.post("/api/content/tus-hook", async (req: Request, res: Response) => {
    if (!hookSecretOk(req)) return res.status(401).json({ RejectUpload: true });
    const type = String(req.body?.Type ?? "");
    const up = req.body?.Event?.Upload ?? {};
    const meta: Record<string, string> = up.MetaData ?? {};
    const tok = verify(meta.token);
    const uploader = tok && tok[0] === "upload" ? tok[1] : null;
    const program = String(meta.program ?? "").toLowerCase();
    const reject = (code: number, msg: string) =>
      res.json({ RejectUpload: true, HTTPResponse: { StatusCode: code, Body: JSON.stringify({ error: msg }), Header: { "Content-Type": "application/json" } } });

    if (type === "pre-create") {
      if (!uploader) return reject(401, "Login expired. Refresh the page and log in again.");
      if (!PROGRAMS.has(program)) return reject(400, "Pick TKD or Kickboxing first.");
      if (!/^video\//i.test(String(meta.filetype ?? ""))) return reject(400, "Only video files can be uploaded.");
      return res.json({});
    }

    if (type === "post-finish") {
      if (!uploader) return res.json({});
      try {
        const db = await getDb();
        if (db) {
          await db.execute(sql`
            INSERT INTO contentClips (uploadId, batchId, filePath, fileName, sizeBytes, program, note, uploader, status, title, titleSource)
            VALUES (${String(up.ID ?? "")}, ${String(meta.batchId ?? "").slice(0, 40) || null}, ${String(up.Storage?.Path ?? "") || null},
                    ${String(meta.filename ?? "").slice(0, 255) || null}, ${Number(up.Size) || null}, ${program},
                    ${String(meta.note ?? "").slice(0, 2000) || null}, ${uploader}, 'uploaded',
                    ${String(meta.title ?? "").trim().slice(0, 160) || null}, ${String(meta.title ?? "").trim() ? "user" : null})
            ON DUPLICATE KEY UPDATE status = status`);
        }
      } catch (e: any) {
        console.error("[content] could not record clip:", e?.message ?? e);
      }
      return res.json({});
    }
    res.json({});
  });

  // ---- Tagging worker (droplet) -------------------------------------------
  // Queue: clips waiting for analysis. Same shared secret as the tusd hook.
  app.get("/api/content/queue", async (req: Request, res: Response) => {
    if (!hookSecretOk(req)) return res.status(401).json({ ok: false });
    const db = await getDb();
    if (!db) return res.json({ ok: true, clips: [] });
    const [rows]: any = await db.execute(sql`
      SELECT id, uploadId, filePath, fileName, program, note, uploader
      FROM contentClips WHERE status IN ('uploaded', 'analyzing') ORDER BY createdAt ASC LIMIT 10`);
    res.json({ ok: true, clips: rows });
  });

  // Result: status + tags for one clip. A repeat of an earlier file (same sha256) goes to "check".
  app.post("/api/content/clip-result", async (req: Request, res: Response) => {
    if (!hookSecretOk(req)) return res.status(401).json({ ok: false });
    const b = req.body ?? {};
    const id = Number(b.id);
    const allowed = new Set(["analyzing", "tagged", "check", "uploaded"]);
    let status = String(b.status ?? "");
    if (!id || !allowed.has(status)) return res.status(400).json({ ok: false, error: "need id and a valid status" });
    const db = await getDb();
    if (!db) return res.status(503).json({ ok: false });
    let checkReason: string | null = b.checkReason ? String(b.checkReason).slice(0, 400) : null;
    const sha = b.sha256 ? String(b.sha256).slice(0, 64) : null;
    if (sha) {
      const [dups]: any = await db.execute(sql`SELECT id FROM contentClips WHERE sha256 = ${sha} AND id <> ${id} LIMIT 1`);
      if ((dups as any[]).length) { status = "check"; checkReason = `Same file as clip #${(dups as any[])[0].id} (uploaded twice)`; }
    }
    await db.execute(sql`
      UPDATE contentClips SET status = ${status},
        sha256 = COALESCE(${sha}, sha256),
        durationSec = COALESCE(${b.durationSec ?? null}, durationSec),
        tagsJson = COALESCE(${b.tags ? JSON.stringify(b.tags) : null}, tagsJson),
        aiDescription = COALESCE(${b.description ? String(b.description).slice(0, 2000) : null}, aiDescription),
        transcript = COALESCE(${b.transcript ? String(b.transcript).slice(0, 4000) : null}, transcript),
        checkReason = ${checkReason},
        analyzedAt = ${status === "tagged" || status === "check" ? new Date() : null}
      WHERE id = ${id}`);
    res.json({ ok: true, status });
  });

  // Called by the page once a whole batch is up: one Telegram ping per batch.
  app.post("/api/content/batch-done", async (req: Request, res: Response) => {
    const u = contentUser(req);
    if (!u) return res.status(401).json({ ok: false });
    const count = Math.max(0, Math.min(500, Number(req.body?.count) || 0));
    const program = String(req.body?.program ?? "") === "kickboxing" ? "Kickboxing" : "TKD";
    if (count) await sendTelegramMessage(`🎬 ${u.name} uploaded ${count} clip${count === 1 ? "" : "s"} (${program}) for the content engine.`);
    res.json({ ok: true });
  });

  app.get("/api/content/clips", async (req: Request, res: Response) => {
    const u = contentUser(req);
    if (!u) return res.status(401).json({ ok: false });
    const db = await getDb();
    if (!db) return res.json({ ok: true, clips: [] });
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 60));
    const [rows]: any = await db.execute(sql`
      SELECT id, uploadId, fileName, sizeBytes, program, note, uploader, status, createdAt, tagsJson, aiDescription, checkReason, durationSec, title, titleSource
      FROM contentClips ORDER BY createdAt DESC LIMIT ${limit}`);
    // Short-lived signed links: media.tmatkd.com asks /api/content/media-auth before serving.
    const exp = Date.now() + 6 * 60 * 60 * 1000;
    const clips = (rows as any[]).map(({ uploadId, ...c }) => ({
      ...c,
      playUrl: uploadId ? `https://media.tmatkd.com/files/${uploadId}?t=${sign(`play|${uploadId}|${exp}`)}` : null,
      thumbUrl: `https://media.tmatkd.com/thumbs/${c.id}.jpg?t=${sign(`thumb|${c.id}|${exp}`)}`,
    }));
    res.json({ ok: true, clips });
  });

  // Rename a clip (Rony or an admin). By clip id, or by tus uploadId right after an upload.
  app.post("/api/content/clip-title", async (req: Request, res: Response) => {
    const u = contentUser(req);
    if (!u) return res.status(401).json({ ok: false });
    const title = String(req.body?.title ?? "").trim().slice(0, 160);
    const id = Number(req.body?.id) || 0;
    const uploadId = String(req.body?.uploadId ?? "").slice(0, 100);
    if (!id && !uploadId) return res.status(400).json({ ok: false, error: "need id or uploadId" });
    const db = await getDb();
    if (!db) return res.status(503).json({ ok: false });
    const [r]: any = id
      ? await db.execute(sql`UPDATE contentClips SET title = ${title || null}, titleSource = ${title ? "user" : null} WHERE id = ${id}`)
      : await db.execute(sql`UPDATE contentClips SET title = ${title || null}, titleSource = ${title ? "user" : null} WHERE uploadId = ${uploadId}`);
    res.json({ ok: true, updated: Number(r?.affectedRows ?? 0) });
  });

  // Auto-naming (a scheduled Claude session on Arfa's plan, no API spend): list unnamed clips
  // that already have frames, then save a title. Can refresh its own auto names, never a name a person typed.
  app.get("/api/content/untitled", async (req: Request, res: Response) => {
    if (!hookSecretOk(req)) return res.status(401).json({ ok: false });
    const db = await getDb();
    if (!db) return res.json({ ok: true, clips: [] });
    const [rows]: any = await db.execute(sql`
      SELECT id, uploadId, fileName, program, note, aiDescription, LEFT(transcript, 400) AS transcript, durationSec
      FROM contentClips WHERE (title IS NULL OR title = '') AND durationSec IS NOT NULL
      ORDER BY createdAt ASC LIMIT 25`);
    res.json({ ok: true, clips: rows });
  });

  app.post("/api/content/auto-title", async (req: Request, res: Response) => {
    if (!hookSecretOk(req)) return res.status(401).json({ ok: false });
    const items: { id: number; title: string }[] = Array.isArray(req.body?.items) ? req.body.items : [];
    const db = await getDb();
    if (!db) return res.status(503).json({ ok: false });
    let updated = 0;
    for (const it of items.slice(0, 50)) {
      const title = String(it?.title ?? "").trim().slice(0, 160);
      if (!Number(it?.id) || !title) continue;
      const [r]: any = await db.execute(sql`
        UPDATE contentClips SET title = ${title}, titleSource = 'auto'
        WHERE id = ${Number(it.id)} AND (title IS NULL OR title = '' OR titleSource = 'auto')`);
      updated += Number(r?.affectedRows ?? 0);
    }
    res.json({ ok: true, updated });
  });

  // Caddy forward_auth for media.tmatkd.com downloads and thumbnails (GET only).
  app.all("/api/content/media-auth", (req: Request, res: Response) => {
    try {
      const raw = String(req.headers["x-forwarded-uri"] ?? "");
      const url = new URL(raw, "https://media.tmatkd.com");
      const parts = verify(url.searchParams.get("t"));
      if (!parts) return res.status(401).end();
      const file = url.pathname.match(/^\/files\/([A-Za-z0-9+_-]+)$/);
      if (file && parts[0] === "play" && parts[1] === file[1]) return res.status(200).end();
      const thumb = url.pathname.match(/^(?:\/thumbs)?\/(\d+)\.jpg$/);
      if (thumb && parts[0] === "thumb" && parts[1] === thumb[1]) return res.status(200).end();
    } catch { /* fall through */ }
    res.status(401).end();
  });
}
