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
      if (meta.consent !== "yes") return reject(400, "Confirm everyone in the clip is cleared for video.");
      if (!/^video\//i.test(String(meta.filetype ?? ""))) return reject(400, "Only video files can be uploaded.");
      return res.json({});
    }

    if (type === "post-finish") {
      if (!uploader) return res.json({});
      try {
        const db = await getDb();
        if (db) {
          await db.execute(sql`
            INSERT INTO contentClips (uploadId, batchId, filePath, fileName, sizeBytes, program, note, uploader, status)
            VALUES (${String(up.ID ?? "")}, ${String(meta.batchId ?? "").slice(0, 40) || null}, ${String(up.Storage?.Path ?? "") || null},
                    ${String(meta.filename ?? "").slice(0, 255) || null}, ${Number(up.Size) || null}, ${program},
                    ${String(meta.note ?? "").slice(0, 2000) || null}, ${uploader}, 'uploaded')
            ON DUPLICATE KEY UPDATE status = status`);
        }
      } catch (e: any) {
        console.error("[content] could not record clip:", e?.message ?? e);
      }
      return res.json({});
    }
    res.json({});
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
    const [rows]: any = await db.execute(sql`
      SELECT id, fileName, sizeBytes, program, note, uploader, status, createdAt
      FROM contentClips ORDER BY createdAt DESC LIMIT 60`);
    res.json({ ok: true, clips: rows });
  });
}
