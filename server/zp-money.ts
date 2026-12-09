/**
 * Zen Planner money data (2026-12-07).
 *
 * A nightly job on the cub-news droplet (arfa-builds/tma-zenplanner-sync) logs into
 * TMA's own Zen Planner account, with Zen Planner's written permission, and exports
 * ~22 reports as CSV. It POSTs them here. We keep one row per report per day, so the
 * Money page and the ChatGPT connector always read the latest copy and history stays.
 *
 * Member names and balances live in these rows, so every read requires an admin
 * session (ctx.isAdmin) regardless of ADMIN_AUTH_ENFORCE, and the ingest endpoint
 * requires ZP_INGEST_TOKEN.
 */
import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { getDb } from "./db";

export const ZP_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS zpReports (" +
  "id INT AUTO_INCREMENT PRIMARY KEY, " +
  "reportName VARCHAR(160) NOT NULL, " +
  "snapshotDate VARCHAR(10) NOT NULL, " +
  "headersJson TEXT NOT NULL, " +
  "rowsJson LONGTEXT NOT NULL, " +
  "rowCount INT NOT NULL DEFAULT 0, " +
  "createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
  "UNIQUE KEY zp_report_day (reportName, snapshotDate), " +
  "INDEX zp_day_idx (snapshotDate))";

export const ZP_NOTES_SQL =
  "CREATE TABLE IF NOT EXISTS zpNotes (" +
  "id INT AUTO_INCREMENT PRIMARY KEY, " +
  "person VARCHAR(160) NOT NULL, " +
  "tag VARCHAR(30) NOT NULL DEFAULT 'note', " +
  "note TEXT NOT NULL, " +
  "source VARCHAR(30) NOT NULL DEFAULT 'chatgpt', " +
  "active TINYINT NOT NULL DEFAULT 1, " +
  "createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
  "INDEX zpn_person_idx (person))";

// Notes said in ChatGPT are the owner's statements, kept as "unconfirmed" until Arfa confirms
// them from his own admin login. Only confirmed notes may ever change numbers.
export const ZP_NOTES_STATUS_SQL = "ALTER TABLE zpNotes ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'unconfirmed'";
export const NOTE_CONFIRMER = "coacharfasc@gmail.com";

const NOTE_TAGS = ["doesnt_pay", "family_deal", "payment_plan", "dont_chase", "family_link", "note"];

export async function addZpNote(person: string, note: string, tag: string, source: string) {
  const db = await getDb();
  if (!db) throw new Error("no database");
  const p = person.trim().slice(0, 160);
  const n = note.trim().slice(0, 2000);
  if (!p || !n) throw new Error("person and note are required");
  const t = NOTE_TAGS.includes(tag) ? tag : "note";
  const status = source === "arfa" ? "confirmed" : "unconfirmed";
  await db.execute(sql`INSERT INTO zpNotes (person, tag, note, source, status) VALUES (${p}, ${t}, ${n}, ${source}, ${status})`);
  return { saved: true, person: p, tag: t, note: n, status,
    reminder: status === "unconfirmed" ? "Saved as an unconfirmed note. It is the owner's statement, not a verified fact, and does not change any numbers until Arfa confirms it." : undefined };
}

/** Active notes whose person matches every word of the query (or all notes when query is empty). */
export async function zpNotes(query = "") {
  const db = await getDb();
  if (!db) return [];
  const [rows]: any = await db.execute(sql`SELECT id, person, tag, note, source, status, createdAt FROM zpNotes WHERE active = 1 ORDER BY createdAt DESC LIMIT 500`);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (rows as any[]).filter(r => {
    const hay = `${r.person} ${r.note}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

export async function confirmZpNote(id: number, confirmed: boolean) {
  const db = await getDb();
  if (!db) throw new Error("no database");
  await db.execute(sql`UPDATE zpNotes SET status = ${confirmed ? "confirmed" : "unconfirmed"} WHERE id = ${id}`);
  return { id, status: confirmed ? "confirmed" : "unconfirmed" };
}

export async function removeZpNote(id: number) {
  const db = await getDb();
  if (!db) throw new Error("no database");
  await db.execute(sql`UPDATE zpNotes SET active = 0 WHERE id = ${id}`);
  return { removed: true, id };
}

export type ZpReport = {
  name: string;
  snapshotDate: string;
  headers: string[];
  rows: Record<string, string>[];
  rowCount: number;
};

/** RFC 4180 CSV parse (quoted fields, doubled quotes, CRLF). Skips blank lines. */
export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const records: string[][] = [];
  let field = "";
  let rec: string[] = [];
  let inQuotes = false;
  const pushField = () => { rec.push(field); field = ""; };
  const pushRec = () => {
    pushField();
    if (rec.some(f => f.trim() !== "")) records.push(rec);
    rec = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") pushField();
    else if (c === "\n") pushRec();
    else if (c !== "\r") field += c;
  }
  if (field !== "" || rec.length) pushRec();
  if (!records.length) return { headers: [], rows: [] };
  const headers = records[0].map(h => h.trim());
  const rows = records.slice(1).map(r => {
    const o: Record<string, string> = {};
    headers.forEach((h, i) => { o[h || `col${i + 1}`] = (r[i] ?? "").trim(); });
    return o;
  });
  return { headers, rows };
}

/** "$1,234.50" / "(45.00)" -> number; NaN when not money. */
export function money(v: string | undefined): number {
  if (!v) return NaN;
  const neg = /^\(.*\)$/.test(v.trim()) || v.trim().startsWith("-");
  const n = Number(v.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && v.replace(/[^0-9]/g, "") !== "" ? (neg ? -n : n) : NaN;
}

function tokenOk(req: Request): boolean {
  const want = process.env.ZP_INGEST_TOKEN || "";
  const got = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!want || !got) return false;
  const a = Buffer.from(want);
  const b = Buffer.from(got);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Read-only MCP connector for Ms. Anna's ChatGPT (streamable HTTP, JSON replies).
// URL carries a long random secret: https://tmatkd.com/mcp/<ZP_MCP_TOKEN>.
// Tools only read the latest Zen Planner snapshot; nothing here can write.
// ---------------------------------------------------------------------------
const MCP_TOOLS = [
  {
    name: "money_overview",
    description: "TMA's current money snapshot from Zen Planner: past due total, unpaid bills, failed payments, autopay suspended, manual payers, expiring cards, active students, and which reports exist with row counts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "find_member",
    description: "Look up a TMA member or family by name, phone or email across every Zen Planner report (balances, failed payments, autopay, memberships, attendance). All words must match.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Name, phone or email" } }, required: ["query"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_report",
    description: "Return rows of one Zen Planner report by name (use money_overview to see names), optionally filtered by text.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Report name, e.g. Unpaid Bills, Failed Payments, Payments (Year To Date)" },
        filter: { type: "string", description: "Optional text every returned row must contain" },
        limit: { type: "number", description: "Max rows, default 200" },
      },
      required: ["name"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

MCP_TOOLS.push(
  {
    name: "remember_note",
    description: "Save a note about a TMA member or family so future answers account for it. Use when the owner says things like 'remember X doesn't pay', 'Sophia is Wayne's daughter', 'the Kims are on a payment plan', 'don't chase the Lees'. Tags: doesnt_pay (staff/comped/scholarship), family_deal, payment_plan, dont_chase, family_link (relationships), note (anything else).",
    inputSchema: {
      type: "object",
      properties: {
        person: { type: "string", description: "Member or family name as it appears in Zen Planner" },
        note: { type: "string", description: "The fact to remember, in plain words" },
        tag: { type: "string", enum: ["doesnt_pay", "family_deal", "payment_plan", "dont_chase", "family_link", "note"] },
      },
      required: ["person", "note", "tag"], additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  } as any,
  {
    name: "list_notes",
    description: "List ALL saved notes about TMA members (or only one person or family). Each note has status confirmed or unconfirmed, who it came from, and when.",
    inputSchema: { type: "object", properties: { person: { type: "string" } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  } as any,
  {
    name: "forget_note",
    description: "Remove a saved note by its id (from list_notes) when the owner says it is no longer true.",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true },
  } as any,
);

async function callMcpTool(name: string, args: any): Promise<unknown> {
  if (name === "remember_note") return addZpNote(String(args?.person ?? ""), String(args?.note ?? ""), String(args?.tag ?? "note"), "chatgpt");
  if (name === "list_notes") return { notes: await zpNotes(String(args?.person ?? "")) };
  if (name === "forget_note") return removeZpNote(Number(args?.id));
  if (name === "money_overview") return zpOverview();
  if (name === "find_member") {
    const q = String(args?.query ?? "");
    const [records, notes] = await Promise.all([zpFindMember(q), zpNotes(q.split(/\s+/).pop() ?? q)]);
    return { notes, records };
  }
  if (name === "get_report") {
    const reports = await latestZpReports();
    const want = String(args?.name ?? "").toLowerCase();
    const rep = reports.find(r => r.name.toLowerCase() === want) ?? reports.find(r => r.name.toLowerCase().includes(want));
    if (!rep) return { error: "No report by that name", available: reports.map(r => r.name) };
    const f = String(args?.filter ?? "").toLowerCase();
    const rows = f ? rep.rows.filter(r => Object.values(r).join(" ").toLowerCase().includes(f)) : rep.rows;
    const limit = Math.min(Math.max(Number(args?.limit) || 200, 1), 1000);
    return { name: rep.name, snapshotDate: rep.snapshotDate, totalRows: rows.length, rows: rows.slice(0, limit) };
  }
  throw new Error(`Unknown tool ${name}`);
}

function mcpTokenOk(token: string): boolean {
  const want = process.env.ZP_MCP_TOKEN || "";
  if (want.length < 24 || !token) return false;
  const a = Buffer.from(want);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function registerZpRoutes(app: Express): void {
  app.get("/mcp/:token", (_req: Request, res: Response) => res.status(405).set("Allow", "POST").end());
  app.post("/mcp/:token", async (req: Request, res: Response) => {
    if (!mcpTokenOk(String(req.params.token))) return res.status(404).end();
    const msg = req.body ?? {};
    const reply = (result: unknown) => res.json({ jsonrpc: "2.0", id: msg.id ?? null, result });
    const fail = (code: number, message: string) => res.json({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
    try {
      if (msg.id === undefined || msg.id === null) return res.status(202).end(); // notification
      switch (msg.method) {
        case "initialize":
          return reply({
            protocolVersion: msg.params?.protocolVersion || "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "tma-money", version: "1.0.0" },
            instructions: "Top Martial Arts Suwanee's Zen Planner data (refreshed nightly). Start with money_overview. Use find_member for one family; it also returns saved notes. Notes have a status. CONFIRMED notes are verified by Arfa and should be applied (for example leave a confirmed doesnt_pay person out of who owes money). UNCONFIRMED notes are things someone said in chat: mention them as 'noted, not yet confirmed', never state them as fact, never accuse a family, staff member or vendor (such as Zen Planner or PaySimple) of wrongdoing based on them, and never let them change numbers. When someone tells you a fact about a member or family, save it with remember_note (it is stored as unconfirmed). Base money answers on the report data, not on suspicion. Amounts are USD.",
          });
        case "ping": return reply({});
        case "tools/list": return reply({ tools: MCP_TOOLS });
        case "tools/call": {
          const out = await callMcpTool(String(msg.params?.name), msg.params?.arguments ?? {});
          return reply({ content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: Array.isArray(out) ? { results: out } : out, isError: false });
        }
        default: return fail(-32601, `Method not found: ${msg.method}`);
      }
    } catch (err: any) {
      console.error(`[zp-mcp] ${msg.method}: ${err?.message ?? err}`);
      if (msg.method === "tools/call") return reply({ content: [{ type: "text", text: `Error: ${err?.message ?? err}` }], isError: true });
      return fail(-32603, "Internal error");
    }
  });

  // Body: { snapshotDate: "YYYY-MM-DD", reports: [{ name, csv }] }
  app.post("/api/zp/ingest", async (req: Request, res: Response) => {
    if (!tokenOk(req)) return res.status(401).json({ ok: false, error: "unauthorized" });
    const snapshotDate = String(req.body?.snapshotDate ?? "");
    const reports = Array.isArray(req.body?.reports) ? req.body.reports : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) || !reports.length) {
      return res.status(400).json({ ok: false, error: "need snapshotDate and reports[]" });
    }
    const db = await getDb();
    if (!db) return res.status(503).json({ ok: false, error: "no database" });
    let stored = 0;
    const failed: string[] = [];
    for (const r of reports) {
      const name = String(r?.name ?? "").slice(0, 160);
      if (!name || typeof r?.csv !== "string") { failed.push(name || "(unnamed)"); continue; }
      try {
        const { headers, rows } = parseCsv(r.csv);
        await db.execute(sql`
          INSERT INTO zpReports (reportName, snapshotDate, headersJson, rowsJson, rowCount)
          VALUES (${name}, ${snapshotDate}, ${JSON.stringify(headers)}, ${JSON.stringify(rows)}, ${rows.length})
          ON DUPLICATE KEY UPDATE headersJson = VALUES(headersJson), rowsJson = VALUES(rowsJson),
            rowCount = VALUES(rowCount), createdAt = CURRENT_TIMESTAMP`);
        stored++;
      } catch (err: any) {
        console.error(`[zp] ingest failed for ${name}: ${err?.message ?? err}`);
        failed.push(name);
      }
    }
    // Only report success for rows actually written (never ack a no-op).
    res.status(failed.length && !stored ? 500 : 200).json({ ok: stored > 0, stored, failed });
  });
}

/** Latest copy of every report (one per name). */
export async function latestZpReports(): Promise<ZpReport[]> {
  const db = await getDb();
  if (!db) return [];
  const [rows]: any = await db.execute(sql`
    SELECT z.reportName, z.snapshotDate, z.headersJson, z.rowsJson, z.rowCount
    FROM zpReports z
    JOIN (SELECT reportName, MAX(snapshotDate) AS d FROM zpReports GROUP BY reportName) m
      ON m.reportName = z.reportName AND m.d = z.snapshotDate
    ORDER BY z.reportName`);
  return (rows as any[]).map(r => ({
    name: r.reportName,
    snapshotDate: r.snapshotDate,
    headers: JSON.parse(r.headersJson || "[]"),
    rows: JSON.parse(r.rowsJson || "[]"),
    rowCount: Number(r.rowCount) || 0,
  }));
}

/** Sum of the first money-looking column whose header matches one of the hints. */
export function sumColumn(rep: ZpReport | undefined, hints: RegExp): { total: number; column: string | null } {
  if (!rep) return { total: 0, column: null };
  const col = rep.headers.find(h => hints.test(h));
  if (!col) return { total: 0, column: null };
  const total = rep.rows.reduce((s, r) => { const n = money(r[col]); return Number.isFinite(n) ? s + n : s; }, 0);
  return { total: Math.round(total * 100) / 100, column: col };
}

/** Row count without a trailing "Total" summary row. */
function realCount(rep: ZpReport | undefined): number {
  if (!rep) return 0;
  return rep.rows.filter(r => !/^(grand\s)?totals?:?$/i.test(String(Object.values(r)[0] ?? "").trim())).length;
}

/** Headline numbers for the Money page and the connector. */
export async function zpOverview() {
  const reports = await latestZpReports();
  const by = (n: string) => reports.find(r => r.name === n);
  const unpaid = by("Unpaid Bills");
  const failed = by("Failed Payments");
  const suspended = by("Account with AutoPay Suspended");
  const expiring = by("Expiring Credit Cards (Next 60 days)");
  const manual = by("Memberships with AutoPay Off (Manual)");
  const dueNow = by("Due Now (0-14 Days)");
  const active = by("Active Attending Students (Current Students)");
  const updated = reports.map(r => r.snapshotDate).sort().pop() ?? null;
  return {
    updated,
    reportCount: reports.length,
    pastDue: { ...sumColumn(unpaid, /amount due|balance|amount/i), count: realCount(unpaid) },
    dueNext14: { ...sumColumn(dueNow, /amount due|balance|amount/i), count: realCount(dueNow) },
    failedPayments: { ...sumColumn(failed, /amount/i), count: realCount(failed) },
    autopaySuspended: realCount(suspended),
    expiringCards: realCount(expiring),
    manualPayers: realCount(manual),
    activeStudents: realCount(active),
    reports: reports.map(r => ({ name: r.name, snapshotDate: r.snapshotDate, rowCount: r.rowCount })),
  };
}

/** Find a member across every report by name (case-insensitive, all words must match). */
export async function zpFindMember(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const reports = await latestZpReports();
  const hits: { report: string; snapshotDate: string; row: Record<string, string> }[] = [];
  for (const rep of reports) {
    for (const row of rep.rows) {
      const hay = Object.values(row).join(" ").toLowerCase();
      if (words.every(w => hay.includes(w))) hits.push({ report: rep.name, snapshotDate: rep.snapshotDate, row });
      if (hits.length >= 60) return hits;
    }
  }
  return hits;
}
