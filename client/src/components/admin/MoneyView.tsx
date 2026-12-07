/**
 * MoneyView (2026-12-07)
 *
 * Owner money page fed by the nightly Zen Planner export (droplet -> /api/zp/ingest).
 * Top: the numbers that need action (past due, failed payments, suspended autopay,
 * expiring cards). Middle: look up any member across every report. Bottom: every
 * exported report as a searchable table.
 */
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertCircle, CreditCard, DollarSign, Search, Users, XCircle, ChevronDown, ChevronRight } from "lucide-react";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

function Stat({ label, value, sub, icon: Icon, tone }: { label: string; value: string; sub?: string; icon: any; tone: "red" | "amber" | "neutral" }) {
  const toneCls = tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : "text-slate-900";
  return (
    <Card>
      <CardContent className="p-4 flex flex-col gap-1">
        <div className="flex items-center gap-2 text-sm text-slate-600"><Icon className="h-4 w-4" />{label}</div>
        <div className={`text-2xl font-semibold tabular-nums ${toneCls}`}>{value}</div>
        {sub ? <div className="text-xs text-slate-500">{sub}</div> : null}
      </CardContent>
    </Card>
  );
}

function ReportTable({ name, headers, rows, filter }: { name: string; headers: string[]; rows: Record<string, string>[]; filter: string }) {
  const [open, setOpen] = useState(false);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? rows.filter(r => Object.values(r).join(" ").toLowerCase().includes(f)) : rows;
  }, [rows, filter]);
  return (
    <Card>
      <button type="button" className="w-full text-left" onClick={() => setOpen(o => !o)}>
        <CardHeader className="py-3 flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{name}
          </CardTitle>
          <Badge variant="secondary" className="tabular-nums">{filter ? `${shown.length} of ${rows.length}` : rows.length} rows</Badge>
        </CardHeader>
      </button>
      {open ? (
        <CardContent className="pt-0">
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto border rounded">
            <Table>
              <TableHeader><TableRow>{headers.map(h => <TableHead key={h} className="whitespace-nowrap">{h}</TableHead>)}</TableRow></TableHeader>
              <TableBody>
                {shown.slice(0, 500).map((r, i) => (
                  <TableRow key={i}>{headers.map(h => <TableCell key={h} className="whitespace-nowrap tabular-nums">{r[h]}</TableCell>)}</TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Past due" value={usd(o.pastDue.total)} sub={`${o.pastDue.count} unpaid bills`} icon={DollarSign} tone="red" />
        <Stat label="Failed payments" value={String(o.failedPayments.count)} sub={o.failedPayments.total ? usd(o.failedPayments.total) : undefined} icon={XCircle} tone="red" />
        <Stat label="Autopay suspended" value={String(o.autopaySuspended)} sub={`${o.manualPayers} paying by hand`} icon={Users} tone="amber" />
        <Stat label="Cards expiring (60 days)" value={String(o.expiringCards)} sub={o.dueNext14.count ? `${usd(o.dueNext14.total)} due in 14 days` : undefined} icon={CreditCard} tone="amber" />
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Look up a member</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="relative max-w-md">
            <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <Input className="pl-9" placeholder="Name, phone or email" value={q} onChange={e => setQ(e.target.value)} aria-label="Member lookup" />
          </div>
          {q.trim().length >= 2 ? (
            lookup.isLoading ? <div className="text-sm text-slate-500">Searching...</div> :
            !lookup.data?.length ? <div className="text-sm text-slate-500">No matches in the latest reports.</div> :
            <div className="flex flex-col gap-2">
              {lookup.data.map((h, i) => (
                <div key={i} className="border rounded p-3 text-sm">
                  <div className="font-medium mb-1">{h.report}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
                    {Object.entries(h.row).filter(([, v]) => v).map(([k, v]) => <span key={k}><span className="text-slate-500">{k}:</span> {v}</span>)}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">All reports</h2>
          <Input className="max-w-xs" placeholder="Filter rows in every report" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter report rows" />
        </div>
        {(reports.data ?? []).map(r => <ReportTable key={r.name} name={r.name} headers={r.headers} rows={r.rows} filter={filter} />)}
      </div>
    </div>
  );
}
