/**
 * MoneyView (2026-12-07)
 *
 * Owner money page fed by the nightly Zen Planner export (droplet -> /api/zp/ingest).
 * Top: the numbers that need action. Then member lookup. Then every report, grouped
 * by importance (Needs action > Money in > Members), with color-coded statuses and
 * programs. Click any row to look that person up across every report.
 */
import { Fragment, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertCircle, CreditCard, DollarSign, Search, Users, XCircle, ChevronDown, ChevronRight, Minus, X, Maximize2 } from "lucide-react";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

// Report order = importance. `open` = expanded on load.
const SECTIONS: { title: string; hint: string; reports: { name: string; open?: boolean }[] }[] = [
  {
    title: "Needs action",
    hint: "Money owed or about to fail. Work these first.",
    reports: [
      { name: "Failed Payments", open: true },
      { name: "Due Now (0-14 Days)", open: true },
      { name: "Unpaid Bills" },
      { name: "Account with AutoPay Suspended" },
      { name: "Expiring Credit Cards (Next 60 days)" },
      { name: "Memberships with AutoPay Off (Manual)" },
    ],
  },
  {
    title: "Money in",
    hint: "What TMA has collected and what is expected.",
    reports: [
      { name: "Profit & Loss Statement" },
      { name: "Monthly Payment Report" },
      { name: "Monthly Revenue by Membership Option" },
      { name: "Projected Earnings" },
      { name: "Payments (Last 90 Days)" },
      { name: "Payments (Year To Date)" },
      { name: "Billing History" },
      { name: "Student Rate Report" },
    ],
  },
  {
    title: "Members",
    hint: "Who is enrolled, joining, pausing and leaving.",
    reports: [
      { name: "Memberships" },
      { name: "Active Attending Students (Current Students)" },
      { name: "New Signups (90 days)" },
      { name: "Canceled Membership Last 30 Days" },
      { name: "Holds (Current)" },
      { name: "Retention Summary" },
      { name: "Drops By Reason" },
    ],
  },
];
// Exported but not useful on this page (layout does not survive as a table).
const HIDDEN = new Set(["Attendance Summary"]);

// Color coding. Statuses: red declined, orange error, blue manual/off, green paid.
// Programs: navy kickboxing, light blue taekwondo, green BJJ, amber after school.
const STATUS_STYLES: [RegExp, string][] = [
  [/^declined$/i, "bg-red-100 text-red-800 border-red-200"],
  [/^(error|failed|returned)$/i, "bg-orange-100 text-orange-800 border-orange-200"],
  [/^(off|manual|autopay off|suspended)$/i, "bg-blue-100 text-blue-800 border-blue-200"],
  [/^(approved|paid|settled|success(ful)?|on|active|current)$/i, "bg-green-50 text-green-700 border-green-200"],
  [/^(pending|hold|on hold)$/i, "bg-amber-50 text-amber-800 border-amber-200"],
  [/^recovered/i, "bg-green-50 text-green-700 border-green-200"],
  [/^still unpaid$/i, "bg-red-100 text-red-800 border-red-200"],
];
const PROGRAM_STYLES: [RegExp, string][] = [
  [/kick\s?boxing/i, "bg-[#1a2d5a] text-white border-[#1a2d5a]"],
  [/\bbjj\b|jiu[\s-]?jitsu/i, "bg-emerald-100 text-emerald-900 border-emerald-200"],
  [/after\s?school/i, "bg-amber-100 text-amber-900 border-amber-200"],
  [/tae\s?kwon\s?do|taekwondo|\btkd\b/i, "bg-sky-100 text-sky-900 border-sky-200"],
];
const RED_ROW = /^(declined|error|failed|returned)$/i;

function chipClass(value: string): string | null {
  const v = value.trim();
  if (!v || v.length > 60) return null;
  for (const [re, cls] of STATUS_STYLES) if (re.test(v)) return cls;
  for (const [re, cls] of PROGRAM_STYLES) if (re.test(v)) return cls;
  return null;
}

function Cell({ value }: { value: string }) {
  const cls = chipClass(value);
  if (!cls) return <>{value}</>;
  return <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${cls}`}>{value}</span>;
}

/** Best guess at the person this row is about, for the click-to-look-up. */
function personOf(row: Record<string, string>): string {
  const get = (re: RegExp) => Object.entries(row).find(([k, v]) => re.test(k) && v)?.[1];
  const first = get(/^first\s?name$/i);
  const last = get(/^last\s?name$/i);
  if (first || last) return `${first ?? ""} ${last ?? ""}`.trim();
  return get(/family\s?name|full\s?name|^name$|member|student|person|customer/i) ?? "";
}

function isTotalRow(row: Record<string, string>): boolean {
  const first = Object.values(row)[0] ?? "";
  return /^(grand\s)?totals?:?$/i.test(first.trim());
}

type Tone = "red" | "rose" | "amber" | "blue";
const TONE_BG: Record<Tone, string> = {
  red: "bg-red-600 hover:bg-red-700",
  rose: "bg-rose-800 hover:bg-rose-900",
  amber: "bg-orange-500 hover:bg-orange-600",
  blue: "bg-blue-600 hover:bg-blue-700",
};

/** Solid tile. Clicking it lists every person behind the number. */
function Stat({ label, value, sub, icon: Icon, tone, onClick }: { label: string; value: string; sub?: string; icon: any; tone: Tone; onClick: () => void }) {
  return (
    <button
      type="button" onClick={onClick}
      className={`text-left rounded-xl p-4 text-white shadow-md hover:shadow-lg transition-shadow focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 ${TONE_BG[tone]}`}
    >
      <div className="flex items-center gap-2 text-sm text-white/85"><Icon className="h-4 w-4" />{label}</div>
      <div className="text-3xl font-semibold tabular-nums mt-1">{value}</div>
      <div className="flex items-center justify-between mt-1 text-xs text-white/80">
        <span>{sub ?? ""}</span><span className="underline underline-offset-2">See who</span>
      </div>
    </button>
  );
}

/** Failed payments that were paid afterwards (same person, approved, same day or later). */
function markRecovered(failed: Record<string, string>[], payments: Record<string, string>[]) {
  return failed.map(f => {
    const who = personOf(f).toLowerCase();
    const when = Date.parse(f["Payment Date"] ?? "");
    const paid = payments.find(p => personOf(p).toLowerCase() === who && /approved/i.test(p["Status"] ?? "") && Date.parse(p["Payment Date"] ?? "") >= when);
    return { ...f, "Since then": paid ? `Recovered: paid ${paid["Payment Amount"] ?? ""} on ${paid["Payment Date"] ?? ""}` : "Still unpaid" };
  });
}

function ReportTable({ name, headers, rows, filter, defaultOpen, onPick }: {
  name: string; headers: string[]; rows: Record<string, string>[]; filter: string; defaultOpen?: boolean; onPick: (who: string) => void;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? rows.filter(r => Object.values(r).join(" ").toLowerCase().includes(f)) : rows;
  }, [rows, filter]);
  const count = rows.filter(r => !isTotalRow(r)).length;
  const alerts = rows.filter(r => Object.values(r).some(v => RED_ROW.test(v.trim()))).length;
  return (
    <Card>
      <button type="button" className="w-full text-left" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <CardHeader className="py-3 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{name}
          </CardTitle>
          <div className="flex items-center gap-2">
            {alerts ? <Badge className="bg-red-100 text-red-800 hover:bg-red-100 tabular-nums">{alerts} declined or error</Badge> : null}
            <Badge variant="secondary" className="tabular-nums">{filter ? `${shown.length} of ${count}` : count} rows</Badge>
          </div>
        </CardHeader>
      </button>
      {open ? (
        <CardContent className="pt-0">
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto border rounded">
            <Table>
              <TableHeader><TableRow>{headers.map(h => <TableHead key={h} className="whitespace-nowrap">{h}</TableHead>)}</TableRow></TableHeader>
              <TableBody>
                {shown.slice(0, 500).map((r, i) => {
                  const who = personOf(r);
                  const total = isTotalRow(r);
                  const bad = Object.values(r).some(v => RED_ROW.test(v.trim()));
                  return (
                    <TableRow
                      key={i}
                      className={`${total ? "font-semibold bg-slate-50" : ""} ${bad ? "bg-red-50/60" : ""} ${who && !total ? "cursor-pointer hover:bg-slate-100" : ""}`}
                      onClick={who && !total ? () => onPick(who) : undefined}
                      title={who && !total ? `Look up ${who}` : undefined}
                    >
                      {headers.map(h => <TableCell key={h} className="whitespace-nowrap tabular-nums"><Cell value={r[h] ?? ""} /></TableCell>)}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
}

function Legend() {
  const chip = (label: string, cls: string) => <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
      {chip("Declined", STATUS_STYLES[0][1])}{chip("Error", STATUS_STYLES[1][1])}{chip("Manual / off", STATUS_STYLES[2][1])}{chip("Paid", STATUS_STYLES[3][1])}
      <span className="mx-1 text-slate-300">|</span>
      {chip("Kickboxing", PROGRAM_STYLES[0][1])}{chip("Taekwondo", PROGRAM_STYLES[3][1])}{chip("BJJ", PROGRAM_STYLES[1][1])}{chip("After school", PROGRAM_STYLES[2][1])}
    </div>
  );
}


// ---------------------------------------------------------------------------
// Member popup: docked bottom-right like a Gmail compose window. Up to 3 open.
// Builds a readable profile from every report row that mentions the person.
// ---------------------------------------------------------------------------
type Hit = { report: string; snapshotDate: string; row: Record<string, string> };
const field = (row: Record<string, string>, re: RegExp) => Object.entries(row).find(([k, v]) => re.test(k) && v && v !== "--")?.[1] ?? "";
const ALERT_REPORTS: Record<string, string> = {
  "Failed Payments": "Payment failed",
  "Unpaid Bills": "Unpaid bill",
  "Due Now (0-14 Days)": "Due soon",
  "Account with AutoPay Suspended": "Autopay suspended",
  "Expiring Credit Cards (Next 60 days)": "Card expiring",
  "Memberships with AutoPay Off (Manual)": "Pays by hand",
};

function MemberProfile({ hits }: { hits: Hit[] }) {
  const alerts = hits.filter(h => ALERT_REPORTS[h.report]);
  const memberships = hits.filter(h => h.report === "Memberships");
  const payRows = hits.filter(h => /^Payments \(|Monthly Payment Report/.test(h.report));
  const seen = new Set<string>();
  const payments = payRows.map(h => ({
    date: field(h.row, /payment date/i), amount: field(h.row, /payment amount|amount approved/i),
    method: field(h.row, /payment method|payment type/i), status: field(h.row, /^status$/i) || "",
  })).filter(p => { const k = p.date + p.amount; if (!p.date || seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 12);
  const billing = hits.find(h => h.report === "Billing History");
  const months = billing ? Object.entries(billing.row).filter(([k, v]) => /'\d\d/.test(k) && v) : [];
  const shownReports = new Set(["Memberships", "Billing History", ...Object.keys(ALERT_REPORTS)]);
  const other = hits.filter(h => !shownReports.has(h.report) && !/^Payments \(|Monthly Payment Report/.test(h.report) && !HIDDEN.has(h.report));

  return (
    <div className="flex flex-col gap-4 text-sm">
      {alerts.length ? (
        <div className="flex flex-col gap-2">
          {alerts.map((h, i) => {
            const red = /Failed|Unpaid/.test(h.report);
            const amount = field(h.row, /amount due|payment amount|last pmt amount|amount/i);
            const date = field(h.row, /due date|payment date|last pmt date|expir/i);
            const why = field(h.row, /confirmation code|last pmt status|status/i);
            return (
              <div key={i} className={`rounded border-l-4 px-3 py-2 ${red ? "border-red-600 bg-red-50" : "border-orange-500 bg-orange-50"}`}>
                <div className={`font-semibold ${red ? "text-red-800" : "text-orange-800"}`}>{ALERT_REPORTS[h.report]}{amount ? ` · ${amount}` : ""}</div>
                <div className="text-slate-600">{[date, why].filter(Boolean).join(" · ")}</div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded border-l-4 border-green-600 bg-green-50 px-3 py-2 text-green-800 font-medium">Nothing owed or failing</div>
      )}

      {memberships.map((h, i) => (
        <div key={i} className="rounded border p-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Cell value={field(h.row, /membership label|label|plan/i)} />
            <Cell value={field(h.row, /mbr\. status|status/i)} />
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
            <dt className="text-slate-500">Monthly</dt><dd className="font-medium tabular-nums">{field(h.row, /payment amount|amount/i) || "-"}</dd>
            <dt className="text-slate-500">Autopay</dt><dd><Cell value={field(h.row, /autopay/i) || "-"} /></dd>
            <dt className="text-slate-500">Started</dt><dd className="tabular-nums">{field(h.row, /begin date|start/i) || "-"}</dd>
            <dt className="text-slate-500">Ends</dt><dd className="tabular-nums">{field(h.row, /end date/i) || "-"}</dd>
          </dl>
        </div>
      ))}

      {payments.length ? (
        <div>
          <div className="font-semibold mb-1">Recent payments</div>
          <table className="w-full text-sm">
            <tbody>
              {payments.map((p, i) => (
                <tr key={i} className="border-t">
                  <td className="py-1.5 tabular-nums text-slate-600">{p.date}</td>
                  <td className="py-1.5 tabular-nums font-medium">{p.amount}</td>
                  <td className="py-1.5 text-slate-500">{p.method}</td>
                  <td className="py-1.5 text-right">{p.status ? <Cell value={p.status} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {months.length ? (
        <div>
          <div className="font-semibold mb-1">Billed by month</div>
          <div className="grid grid-cols-4 gap-1">
            {months.map(([m, v]) => (
              <div key={m} className="rounded bg-slate-50 border px-2 py-1">
                <div className="text-[11px] text-slate-500">{m}</div>
                <div className="tabular-nums font-medium">{v}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {other.length ? (
        <details className="rounded border">
          <summary className="cursor-pointer px-3 py-2 font-medium">More details ({other.length})</summary>
          <div className="flex flex-col divide-y">
            {other.map((h, i) => (
              <div key={i} className="px-3 py-2">
                <div className="text-xs font-semibold text-slate-500 mb-1">{h.report}</div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">
                  {Object.entries(h.row).filter(([, v]) => v && v !== "--").map(([k, v]) => (
                    <Fragment key={k}><dt className="text-slate-500">{k}</dt><dd className="tabular-nums"><Cell value={v} /></dd></Fragment>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function MemberPopup({ name, index, onClose }: { name: string; index: number; onClose: () => void }) {
  const [min, setMin] = useState(false);
  const [big, setBig] = useState(false);
  const q = trpc.money.findMember.useQuery({ q: name });
  const surname = name.trim().split(/\s+/).pop() ?? name;
  const notes = trpc.money.notes.useQuery({ q: surname });
  const utils = trpc.useUtils();
  const addNote = trpc.money.addNote.useMutation({ onSuccess: () => { setDraft(""); utils.money.notes.invalidate(); } });
  const removeNote = trpc.money.removeNote.useMutation({ onSuccess: () => utils.money.notes.invalidate() });
  const [draft, setDraft] = useState("");
  const right = 16 + index * 436;
  return (
    <div
      role="dialog" aria-label={`Member ${name}`}
      className={`fixed bottom-0 z-50 flex flex-col bg-white border border-slate-300 rounded-t-lg shadow-2xl max-sm:!right-0 max-sm:w-full ${big ? "w-[640px]" : "w-[420px]"}`}
      style={{ right: `calc(var(--assistant-w, 0px) + ${right}px)`, maxHeight: min ? undefined : big ? "88vh" : "70vh" }}
    >
      <div className="flex items-center gap-2 bg-[#1a2d5a] text-white px-3 py-2 rounded-t-lg cursor-pointer" onClick={() => setMin(m => !m)}>
        <div className="flex-1 font-semibold truncate">{name}</div>
        <button type="button" aria-label={min ? "Expand" : "Minimize"} className="p-1 rounded hover:bg-white/15" onClick={e => { e.stopPropagation(); setMin(m => !m); }}><Minus className="h-4 w-4" /></button>
        <button type="button" aria-label="Larger" className="p-1 rounded hover:bg-white/15" onClick={e => { e.stopPropagation(); setBig(b => !b); setMin(false); }}><Maximize2 className="h-4 w-4" /></button>
        <button type="button" aria-label="Close" className="p-1 rounded hover:bg-white/15" onClick={e => { e.stopPropagation(); onClose(); }}><X className="h-4 w-4" /></button>
      </div>
      {!min ? (
        <div className="overflow-y-auto p-4">
          <div className="mb-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm flex flex-col gap-2">
            <div className="font-semibold text-amber-900">Notes</div>
            {(notes.data ?? []).length ? (notes.data ?? []).map((n: any) => (
              <div key={n.id} className="flex items-start justify-between gap-2">
                <div><span className="font-medium">{n.person}:</span> {n.note} <NoteStatus status={n.status} /></div>
                <button type="button" className="text-xs text-amber-800 underline flex-none" onClick={() => removeNote.mutate({ id: n.id })}>Remove</button>
              </div>
            )) : <div className="text-amber-800/80">No notes yet. Tell ChatGPT "remember..." or add one here.</div>}
            <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (draft.trim()) addNote.mutate({ person: name, note: draft.trim(), tag: "note" }); }}>
              <input className="flex-1 border border-amber-300 rounded px-2 py-1.5 bg-white" placeholder={`Add a note about ${name}`} value={draft} onChange={e => setDraft(e.target.value)} aria-label="New note" />
              <button type="submit" disabled={addNote.isPending || !draft.trim()} className="rounded px-3 text-white font-semibold bg-[#1a2d5a] disabled:opacity-50">Save</button>
            </form>
          </div>
          {q.isLoading ? <div className="text-slate-500 text-sm">Loading...</div>
            : !q.data?.length ? <div className="text-slate-500 text-sm">No records for {name}.</div>
            : <MemberProfile hits={q.data as Hit[]} />}
        </div>
      ) : null}
    </div>
  );
}

const NOTE_TAG_LABEL: Record<string, string> = {
  doesnt_pay: "Doesn't pay", family_deal: "Family deal", payment_plan: "Payment plan",
  dont_chase: "Don't chase", family_link: "Family link", note: "Note",
};

function NoteStatus({ status }: { status?: string }) {
  return status === "confirmed"
    ? <span className="rounded border border-green-200 bg-green-50 px-1.5 py-0.5 text-[11px] font-medium text-green-700">Confirmed</span>
    : <span className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Unconfirmed</span>;
}

function NotesPanel({ onPick }: { onPick: (who: string) => void }) {
  const notes = trpc.money.notes.useQuery({});
  const me = trpc.money.whoami.useQuery();
  const utils = trpc.useUtils();
  const confirm = trpc.money.confirmNote.useMutation({ onSuccess: () => utils.money.notes.invalidate() });
  const remove = trpc.money.removeNote.useMutation({ onSuccess: () => utils.money.notes.invalidate() });
  const [open, setOpen] = useState(false);
  const list = (notes.data ?? []) as any[];
  const unconfirmed = list.filter(n => n.status !== "confirmed").length;
  return (
    <Card>
      <button type="button" className="w-full text-left" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <CardHeader className="py-3 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2">{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}All notes</CardTitle>
          <div className="flex gap-2">
            {unconfirmed ? <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100 tabular-nums">{unconfirmed} unconfirmed</Badge> : null}
            <Badge variant="secondary" className="tabular-nums">{list.length} notes</Badge>
          </div>
        </CardHeader>
      </button>
      {open ? (
        <CardContent className="pt-0 flex flex-col gap-2 text-sm">
          <p className="text-xs text-slate-500">Unconfirmed notes are things someone said in ChatGPT or on the shared login. They are shown as statements, never as facts, and never change any numbers.{me.data?.canConfirm ? " Confirm the ones you have checked." : ""}</p>
          {!list.length ? <div className="text-slate-500">No notes yet.</div> : list.map(n => (
            <div key={n.id} className="border rounded p-2 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="font-semibold underline-offset-2 hover:underline" onClick={() => onPick(n.person)}>{n.person}</button>
                  <span className="text-[11px] text-slate-500">{NOTE_TAG_LABEL[n.tag] ?? n.tag}</span>
                  <NoteStatus status={n.status} />
                </div>
                <div className="text-slate-700 mt-0.5">{n.note}</div>
                <div className="text-[11px] text-slate-400">via {n.source === "chatgpt" ? "ChatGPT" : n.source === "arfa" ? "Arfa" : "dashboard"} · {new Date(n.createdAt).toLocaleDateString()}</div>
              </div>
              <div className="flex gap-2 flex-none">
                {me.data?.canConfirm ? (
                  <button type="button" className="text-xs underline" onClick={() => confirm.mutate({ id: n.id, confirmed: n.status !== "confirmed" })}>{n.status === "confirmed" ? "Unconfirm" : "Confirm"}</button>
                ) : null}
                <button type="button" className="text-xs underline text-red-700" onClick={() => remove.mutate({ id: n.id })}>Remove</button>
              </div>
            </div>
          ))}
        </CardContent>
      ) : null}
    </Card>
  );
}

export default function MoneyView() {
  const overview = trpc.money.overview.useQuery(undefined, { staleTime: 5 * 60_000 });
  const reports = trpc.money.reports.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const lookup = trpc.money.findMember.useQuery({ q }, { enabled: q.trim().length >= 2 });
  const lookupRef = useRef<HTMLDivElement>(null);

  const [popups, setPopups] = useState<string[]>([]);
  const pick = (who: string) => setPopups(p => [who, ...p.filter(x => x.toLowerCase() !== who.toLowerCase())].slice(0, 3));
  const close = (who: string) => setPopups(p => p.filter(x => x !== who));
  const people = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of lookup.data ?? []) { const w = personOf(h.row); if (w) m.set(w, (m.get(w) ?? 0) + 1); }
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [lookup.data]);

  const byName = useMemo(() => {
    const m = new Map((reports.data ?? []).map(r => [r.name, r]));
    const failed = m.get("Failed Payments");
    const pays = m.get("Payments (Last 90 Days)");
    if (failed && pays) {
      m.set("Failed Payments", { ...failed, headers: [...failed.headers.filter(h => h !== "Since then"), "Since then"], rows: markRecovered(failed.rows, pays.rows) });
    }
    return m;
  }, [reports.data]);
  const [tile, setTile] = useState<null | { title: string; reports: string[] }>(null);
  const failedRows = byName.get("Failed Payments")?.rows ?? [];
  const stillFailed = failedRows.filter(r => r["Since then"] === "Still unpaid");
  const recovered = failedRows.length - stillFailed.length;
  const stillFailedTotal = stillFailed.reduce((t, r) => t + (Number(String(r["Payment Amount"] ?? "").replace(/[^0-9.]/g, "")) || 0), 0);
  const placed = new Set(SECTIONS.flatMap(s => s.reports.map(r => r.name)));
  const others = (reports.data ?? []).filter(r => !placed.has(r.name) && !HIDDEN.has(r.name));

  if (overview.error) {
    return <div className="p-6 text-red-700 flex items-center gap-2"><AlertCircle className="h-4 w-4" />{overview.error.message}</div>;
  }
  const o = overview.data;
  if (!o) return <div className="p-6 text-slate-500">Loading money data...</div>;
  if (!o.reportCount) {
    return <div className="p-6 text-slate-600">No Zen Planner data yet. The nightly export fills this page after its first run.</div>;
  }

  return (
    <div className="p-4 md:p-6 flex flex-col gap-6 max-w-[1200px]">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Money</h1>
          <p className="text-sm text-slate-600">From Zen Planner, updated nightly. Last update {o.updated}.</p>
        </div>
        <div className="text-sm text-slate-600 tabular-nums">{o.activeStudents} active students</div>
      </div>

      <div ref={lookupRef}>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Look up a member</CardTitle></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="relative max-w-md">
              <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <Input className="pl-9" placeholder="Name, phone or email (or click any row below)" onKeyDown={e => { if (e.key === "Enter" && people[0]) pick(people[0][0]); }} value={q} onChange={e => setQ(e.target.value)} aria-label="Member lookup" />
            </div>
            {q.trim().length >= 2 ? (
              lookup.isLoading ? <div className="text-sm text-slate-500">Searching...</div> :
              !people.length ? <div className="text-sm text-slate-500">No matches in the latest reports.</div> :
              <div className="flex flex-wrap gap-2">
                {people.map(([who, n]) => (
                  <button key={who} type="button" onClick={() => pick(who)}
                    className="rounded-full border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100 min-h-[36px]">
                    {who} <span className="text-slate-400 tabular-nums">· {n}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Failed payments, still unpaid" value={String(failedRows.length ? stillFailed.length : o.failedPayments.count)}
          sub={failedRows.length ? `${usd(stillFailedTotal)} · ${recovered} recovered` : usd(o.failedPayments.total)} icon={XCircle} tone="red"
          onClick={() => setTile({ title: "Failed payments", reports: ["Failed Payments"] })} />
        <Stat label="Past due" value={usd(o.pastDue.total)} sub={`${o.pastDue.count} unpaid bills`} icon={DollarSign} tone="rose"
          onClick={() => setTile({ title: "Past due", reports: ["Unpaid Bills"] })} />
        <Stat label="Due in 14 days" value={usd(o.dueNext14.total)} sub={`${o.dueNext14.count} bills, ${o.expiringCards} cards expiring`} icon={CreditCard} tone="amber"
          onClick={() => setTile({ title: "Due in the next 14 days", reports: ["Due Now (0-14 Days)", "Expiring Credit Cards (Next 60 days)"] })} />
        <Stat label="Autopay suspended" value={String(o.autopaySuspended)} sub={`${o.manualPayers} paying by hand`} icon={Users} tone="blue"
          onClick={() => setTile({ title: "Autopay", reports: ["Account with AutoPay Suspended", "Memberships with AutoPay Off (Manual)"] })} />
      </div>

      <NotesPanel onPick={pick} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Legend />
        <Input className="max-w-xs" placeholder="Filter rows in every report" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter report rows" />
      </div>

      {SECTIONS.map(section => {
        const items = section.reports.map(r => ({ ...r, data: byName.get(r.name) })).filter(r => r.data);
        if (!items.length) return null;
        return (
          <section key={section.title} className="flex flex-col gap-3">
            <div>
              <h2 className="text-lg font-semibold">{section.title}</h2>
              <p className="text-sm text-slate-500">{section.hint}</p>
            </div>
            {items.map(r => (
              <ReportTable key={r.name} name={r.name} headers={r.data!.headers} rows={r.data!.rows} filter={filter} defaultOpen={r.open} onPick={pick} />
            ))}
          </section>
        );
      })}
      {others.length ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Other reports</h2>
          {others.map(r => <ReportTable key={r.name} name={r.name} headers={r.headers} rows={r.rows} filter={filter} onPick={pick} />)}
        </section>
      ) : null}
      <Dialog open={!!tile} onOpenChange={v => { if (!v) setTile(null); }}>
        <DialogContent className="max-w-5xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{tile?.title}</DialogTitle></DialogHeader>
          <p className="text-sm text-slate-500 -mt-2">Click a person to open their profile.</p>
          <div className="flex flex-col gap-3">
            {(tile?.reports ?? []).map(n => byName.get(n)).filter(Boolean).map(r => (
              <ReportTable key={r!.name} name={r!.name} headers={r!.headers} rows={r!.rows} filter="" defaultOpen onPick={who => { setTile(null); pick(who); }} />
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {popups.map((who, i) => <MemberPopup key={who} name={who} index={i} onClose={() => close(who)} />)}
    </div>
  );
}
