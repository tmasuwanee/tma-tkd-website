/**
 * /content (2026-12-07). Rony's clip upload page for the TMA Content Engine.
 * Phone-first. Log in, pick TKD or Kickboxing, optional note,
 * pick clips, watch them upload (resumable) to media.tmatkd.com.
 */
import { useEffect, useRef, useState } from "react";
import * as tus from "tus-js-client";

type Me = { name: string; role: string };
type Item = { id: string; file: File; pct: number; state: "waiting" | "uploading" | "done" | "error"; error?: string; title: string };
type Clip = { id: number; fileName: string | null; sizeBytes: number | null; program: string; note: string | null; uploader: string; status: string; createdAt: string; tagsJson: string | null; aiDescription: string | null; checkReason: string | null; durationSec?: number | null; playUrl?: string | null; thumbUrl?: string | null; title?: string | null; titleSource?: string | null };

function tagList(c: Clip): string[] {
  try {
    const t = JSON.parse(c.tagsJson || "{}");
    return [...(t.techniques ?? []), t.video_type, t.belt_level, t.age_group].filter((x: unknown) => typeof x === "string" && x && x !== "unknown").slice(0, 8);
  } catch { return []; }
}

const NAVY = "#1a2d5a";
const mb = (n: number) => `${(n / 1048576).toFixed(n > 104857600 ? 0 : 1)} MB`;
const STATUS: Record<string, { label: string; cls: string }> = {
  uploaded: { label: "Uploaded", cls: "bg-slate-100 text-slate-700" },
  analyzing: { label: "Analyzing", cls: "bg-blue-100 text-blue-800" },
  tagged: { label: "Tagged", cls: "bg-green-100 text-green-800" },
  check: { label: "Check this", cls: "bg-orange-100 text-orange-800" },
};

function Login({ onDone }: { onDone: (m: Me) => void }) {
  const [username, setU] = useState("");
  const [password, setP] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr("");
    const r = await fetch("/api/staff/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }), credentials: "include" });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok && j.ok) onDone({ name: j.name, role: j.role }); else setErr(j.error || "Could not log in");
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4 max-w-sm w-full">
      <h1 className="text-2xl font-semibold" style={{ color: NAVY }}>TMA Content Upload</h1>
      <label className="flex flex-col gap-1 text-sm font-medium">Username
        <input className="border rounded-lg px-3 py-3 text-base" autoCapitalize="none" autoComplete="username" value={username} onChange={e => setU(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">Password
        <input className="border rounded-lg px-3 py-3 text-base" type="password" autoComplete="current-password" value={password} onChange={e => setP(e.target.value)} />
      </label>
      {err ? <div className="text-sm text-red-700">{err}</div> : null}
      <button type="submit" disabled={busy} className="rounded-lg py-3 text-white font-semibold disabled:opacity-60" style={{ background: NAVY }}>{busy ? "Logging in..." : "Log in"}</button>
    </form>
  );
}


function ClipTitle({ c }: { c: Clip }) {
  const [title, setTitle] = useState(c.title ?? "");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    await fetch("/api/content/clip-title", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: c.id, title }) }).catch(() => {});
    setSaving(false); setEditing(false);
  };
  if (editing) {
    return (
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); save(); }}>
        <input autoFocus className="flex-1 border rounded-md px-2 py-1.5 text-sm" value={title} onChange={e => setTitle(e.target.value)} aria-label="Clip name" />
        <button type="submit" disabled={saving} className="rounded-md px-3 text-sm font-semibold text-white" style={{ background: NAVY }}>{saving ? "..." : "Save"}</button>
      </form>
    );
  }
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="font-semibold truncate">{title || "Untitled clip"}</div>
        {c.titleSource === "auto" && title ? <div className="text-[11px] text-slate-500">Named automatically</div> : null}
      </div>
      <button type="button" onClick={() => setEditing(true)} className="flex-none text-slate-500 hover:text-slate-900 p-1" aria-label="Rename clip">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
      </button>
    </div>
  );
}

function ClipCard({ c }: { c: Clip }) {
  const [playing, setPlaying] = useState(false);
  const [noThumb, setNoThumb] = useState(false);
  const st = STATUS[c.status] ?? STATUS.uploaded;
  const tags = tagList(c);
  return (
    <div className="bg-white border rounded-lg overflow-hidden flex flex-col">
      <div className="aspect-[9/16] max-h-[420px] bg-slate-900 relative">
        {playing && c.playUrl ? (
          <video src={c.playUrl} controls autoPlay playsInline className="w-full h-full object-contain bg-black" />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} disabled={!c.playUrl} className="w-full h-full relative" aria-label={`Play ${c.fileName ?? "clip"}`}>
            {!noThumb && c.thumbUrl ? <img src={c.thumbUrl} alt="" loading="lazy" onError={() => setNoThumb(true)} className="w-full h-full object-cover" /> : null}
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="h-14 w-14 rounded-full bg-white/90 flex items-center justify-center shadow">
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="#1a2d5a"><path d="M8 5v14l11-7z" /></svg>
              </span>
            </span>
          </button>
        )}
      </div>
      <div className="p-3 flex flex-col gap-1.5 text-sm">
        <ClipTitle c={c} />
        <div className="flex items-center justify-between gap-2">
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${c.program === "kickboxing" ? "bg-[#1a2d5a] text-white" : "bg-sky-100 text-sky-900"}`}>{c.program === "kickboxing" ? "Kickboxing" : "TKD"}</span>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
        </div>
        {c.checkReason ? <div className="text-xs text-orange-800">{c.checkReason}</div> : null}
        {c.aiDescription ? <div className="text-slate-800">{c.aiDescription}</div> : null}
        {c.note ? <div className="text-xs text-slate-600"><span className="font-medium">Note:</span> {c.note}</div> : null}
        {tags.length ? <div className="flex flex-wrap gap-1">{tags.map(t => <span key={t} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-700">{t}</span>)}</div> : null}
        <div className="text-[11px] text-slate-500 tabular-nums">
          {c.uploader} · {new Date(c.createdAt).toLocaleDateString()}{c.durationSec ? ` · ${Math.round(Number(c.durationSec))}s` : ""}{c.sizeBytes ? ` · ${mb(c.sizeBytes)}` : ""}
        </div>
      </div>
    </div>
  );
}

function Library() {
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [program, setProgram] = useState("all");
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  useEffect(() => {
    fetch("/api/content/clips?limit=500", { credentials: "include" }).then(r => r.ok ? r.json() : { clips: [] }).then(j => setClips(j.clips ?? [])).catch(() => setClips([]));
  }, []);
  if (!clips) return <div className="text-slate-500 p-4">Loading library...</div>;
  const f = q.trim().toLowerCase();
  const shown = clips.filter(c =>
    (program === "all" || c.program === program) &&
    (status === "all" || c.status === status) &&
    (!f || [c.title, c.fileName, c.note, c.aiDescription, c.tagsJson, c.uploader].join(" ").toLowerCase().includes(f)));
  const pill = (active: boolean) => `rounded-full px-3 py-1.5 text-sm border min-h-[36px] ${active ? "bg-[#1a2d5a] text-white border-[#1a2d5a]" : "bg-white text-slate-700 border-slate-300"}`;
  return (
    <div className="flex flex-col gap-3">
      <input className="border rounded-lg px-3 py-3 text-base bg-white" placeholder="Search: roundhouse, yellow belts, padwork..." value={q} onChange={e => setQ(e.target.value)} aria-label="Search clips" />
      <div className="flex flex-wrap gap-2">
        {[["all", "All"], ["tkd", "TKD"], ["kickboxing", "Kickboxing"]].map(([v, l]) => <button key={v} type="button" className={pill(program === v)} onClick={() => setProgram(v)}>{l}</button>)}
        <span className="w-px bg-slate-300 mx-1" />
        {[["all", "Any status"], ["tagged", "Tagged"], ["check", "Check this"], ["uploaded", "Waiting"]].map(([v, l]) => <button key={v} type="button" className={pill(status === v)} onClick={() => setStatus(v)}>{l}</button>)}
      </div>
      <div className="text-xs text-slate-500 tabular-nums">{shown.length} of {clips.length} clips</div>
      {!shown.length ? <div className="text-sm text-slate-500">No clips match.</div> : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">{shown.map(c => <ClipCard key={c.id} c={c} />)}</div>
      )}
    </div>
  );
}

export default function ContentUpload() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [tab, setTab] = useState<"upload" | "library">("upload");
  const [program, setProgram] = useState<"tkd" | "kickboxing" | "">("");
  const [note, setNote] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [running, setRunning] = useState(false);
  const [clips, setClips] = useState<Clip[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadClips = () => fetch("/api/content/clips", { credentials: "include" }).then(r => r.ok ? r.json() : { clips: [] }).then(j => setClips(j.clips ?? [])).catch(() => {});
  useEffect(() => {
    fetch("/api/staff/me", { credentials: "include" }).then(async r => setMe(r.ok ? await r.json() : null)).catch(() => setMe(null));
  }, []);
  useEffect(() => { if (me) loadClips(); }, [me]);

  const update = (id: string, patch: Partial<Item>) => setItems(xs => xs.map(x => x.id === id ? { ...x, ...patch } : x));
  const titlesRef = useRef<Record<string, string>>({});
  const setTitle = (id: string, title: string) => { titlesRef.current[id] = title; update(id, { title }); };
  const saveTitleByUpload = async (uploadId: string, title: string) => {
    for (let i = 0; i < 4; i++) { // the server records the clip a moment after the upload finishes
      const r = await fetch("/api/content/clip-title", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uploadId, title }) }).then(r => r.json()).catch(() => null);
      if (r?.updated) return;
      await new Promise(res => setTimeout(res, 1500));
    }
  };

  const start = async () => {
    if (!program || !items.length) return;
    setRunning(true);
    const t = await fetch("/api/content/upload-token", { method: "POST", credentials: "include" }).then(r => r.json()).catch(() => null);
    if (!t?.token) { setRunning(false); alert("Your login expired. Refresh and log in again."); return; }
    const batchId = Math.random().toString(36).slice(2, 12);
    let ok = 0;
    for (const it of items.filter(i => i.state !== "done")) {
      update(it.id, { state: "uploading", pct: 0, error: undefined });
      const done = await new Promise<boolean>(resolve => {
        const up = new tus.Upload(it.file, {
          endpoint: t.endpoint,
          chunkSize: 2 * 1024 * 1024, // small chunks: the droplet proxy allows 30s per request, so weak phone signal still fits
          retryDelays: [0, 2000, 5000, 10000, 20000, 30000],
          metadata: { filename: it.file.name, filetype: it.file.type || "video/mp4", program, note, token: t.token, batchId, title: it.title.trim() },
          onProgress: (sent, total) => update(it.id, { pct: Math.round((sent / total) * 100) }),
          onSuccess: () => {
            update(it.id, { state: "done", pct: 100 });
            // Name may have been edited while uploading: save the latest one once the clip is recorded.
            const uploadId = (up.url ?? "").split("/").pop();
            const latest = titlesRef.current[it.id];
            if (uploadId && latest !== undefined) saveTitleByUpload(uploadId, latest);
            resolve(true);
          },
          onError: err => {
            let msg = "Upload failed";
            try { msg = JSON.parse((err as any)?.originalResponse?.getBody?.() ?? "{}").error || msg; } catch { /* keep default */ }
            update(it.id, { state: "error", error: msg }); resolve(false);
          },
        });
        up.findPreviousUploads().then(prev => { if (prev.length) up.resumeFromPreviousUpload(prev[0]); up.start(); });
      });
      if (done) ok++;
    }
    if (ok) await fetch("/api/content/batch-done", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ count: ok, program }) }).catch(() => {});
    setRunning(false);
    loadClips();
  };

  if (me === undefined) return <div className="min-h-screen flex items-center justify-center text-slate-500">Loading...</div>;
  if (!me) return <div className="min-h-screen flex items-start justify-center p-6 pt-16 bg-slate-50"><Login onDone={setMe} /></div>;

  const allDone = items.length > 0 && items.every(i => i.state === "done");
  return (
    <div className="min-h-screen bg-slate-50">
      <header className="px-4 py-3 text-white flex items-center justify-between" style={{ background: NAVY }}>
        <div className="font-semibold">TMA Content</div>
        <div className="text-sm text-white/80">{me.name}</div>
      </header>
      <nav className="bg-white border-b flex" aria-label="Sections">
        {([["upload", "Upload"], ["library", "Library"]] as const).map(([v, l]) => (
          <button key={v} type="button" onClick={() => setTab(v)} aria-current={tab === v ? "page" : undefined}
            className={`flex-1 py-3 text-sm font-semibold border-b-2 ${tab === v ? "border-[#c41e3a] text-[#1a2d5a]" : "border-transparent text-slate-500"}`}>{l}</button>
        ))}
      </nav>
      {tab === "library" ? <main className="max-w-5xl mx-auto p-4"><Library /></main> : null}
      <main className={`max-w-xl mx-auto p-4 flex flex-col gap-5 ${tab === "upload" ? "" : "hidden"}`}>
        <section className="flex flex-col gap-2">
          <div className="font-semibold">1. Program</div>
          <div className="grid grid-cols-2 gap-2">
            {([["tkd", "TKD"], ["kickboxing", "Kickboxing"]] as const).map(([v, label]) => (
              <button key={v} type="button" onClick={() => setProgram(v)} disabled={running}
                className={`rounded-lg py-4 font-semibold border-2 ${program === v ? "text-white" : "bg-white text-slate-800 border-slate-300"}`}
                style={program === v ? { background: v === "kickboxing" ? NAVY : "#0284c7", borderColor: v === "kickboxing" ? NAVY : "#0284c7" } : undefined}>
                {label}
              </button>
            ))}
          </div>
        </section>


        <section className="flex flex-col gap-2">
          <div className="font-semibold">2. Clips</div>
          <input ref={fileRef} type="file" accept="video/*" multiple className="hidden"
            onChange={e => { const fs = Array.from(e.target.files ?? []); setItems(xs => [...xs, ...fs.map(f => ({ id: `${f.name}-${f.size}-${f.lastModified}`, file: f, pct: 0, state: "waiting" as const, title: "" }))].filter((x, i, a) => a.findIndex(y => y.id === x.id) === i)); e.target.value = ""; }} />
          <button type="button" onClick={() => fileRef.current?.click()} disabled={running} className="rounded-lg py-4 border-2 border-dashed border-slate-400 bg-white font-semibold text-slate-700">
            + Choose clips from your phone
          </button>
          {items.length ? (
            <ul className="flex flex-col gap-2">
              {items.map(it => (
                <li key={it.id} className="bg-white border rounded-lg p-3">
                  <div className="flex justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{it.file.name}</span>
                    <span className="text-slate-500 tabular-nums flex-none">{mb(it.file.size)}</span>
                  </div>
                  <input className="mt-2 w-full border rounded-md px-2 py-2 text-sm" placeholder="Name this clip (optional)" value={it.title}
                    onChange={e => setTitle(it.id, e.target.value)} disabled={it.state === "done"} aria-label={`Name for ${it.file.name}`} />
                  <div className="h-2 bg-slate-100 rounded mt-2 overflow-hidden">
                    <div className={`h-full ${it.state === "error" ? "bg-red-500" : it.state === "done" ? "bg-green-600" : "bg-sky-600"}`} style={{ width: `${it.pct}%` }} />
                  </div>
                  <div className="text-xs mt-1 text-slate-500">
                    {it.state === "waiting" ? "Ready" : it.state === "uploading" ? `Uploading ${it.pct}%` : it.state === "done" ? "Uploaded" : <span className="text-red-700">{it.error}</span>}
                    {it.state === "waiting" && !running ? <button type="button" className="ml-3 underline" onClick={() => setItems(xs => xs.filter(x => x.id !== it.id))}>Remove</button> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="flex flex-col gap-2">
          <label className="font-semibold" htmlFor="note">3. Note (optional)</label>
          <input id="note" className="border rounded-lg px-3 py-3 text-base bg-white" placeholder="Yellow belts, roundhouse on pads, kids class" value={note} onChange={e => setNote(e.target.value)} disabled={running} />
        </section>


        <button type="button" onClick={start} disabled={running || !program || !items.length || allDone}
          className="rounded-lg py-4 text-white font-semibold text-lg disabled:opacity-50" style={{ background: "#c41e3a" }}>
          {running ? "Uploading... keep this page open" : allDone ? "All uploaded" : `Upload ${items.filter(i => i.state !== "done").length || ""} clip${items.length === 1 ? "" : "s"}`}
        </button>
        {!program ? <div className="text-xs text-slate-500 -mt-3">Pick TKD or Kickboxing.</div> : null}
        {allDone ? <button type="button" className="underline text-sm" onClick={() => { setItems([]); setNote(""); }}>Start a new batch</button> : null}

        <section className="flex flex-col gap-2 pt-2">
          <div className="font-semibold">Recent uploads</div>
          {!clips.length ? <div className="text-sm text-slate-500">Nothing yet.</div> : (
            <ul className="flex flex-col divide-y bg-white border rounded-lg">
              {clips.map(c => {
                const st = STATUS[c.status] ?? STATUS.uploaded;
                return (
                  <li key={c.id} className="p-3 flex items-start justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{c.title || c.fileName || `Clip ${c.id}`}</div>
                      <div className="text-xs text-slate-500">{c.program === "kickboxing" ? "Kickboxing" : "TKD"} · {new Date(c.createdAt).toLocaleString()}</div>
                      {c.checkReason ? <div className="text-xs text-orange-800 mt-1">{c.checkReason}</div> : null}
                      {c.aiDescription ? <div className="text-xs text-slate-700 mt-1">{c.aiDescription}</div> : null}
                      {tagList(c).length ? <div className="flex flex-wrap gap-1 mt-1">{tagList(c).map(t => <span key={t} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-700">{t}</span>)}</div> : null}
                    </div>
                    <span className={`flex-none rounded px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
