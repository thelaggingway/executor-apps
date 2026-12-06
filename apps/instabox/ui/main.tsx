import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Infer } from "apps";
import { createAppClient, queryReference } from "apps/client";
import type { overview } from "../index.js";
import { Overview } from "../schema.js";
import "./style.css";

type Data = Infer<typeof Overview>;
type Workspace = Data["workspaces"][number];
type Row = Record<string, unknown>;

const client = createAppClient();
const overviewRef = queryReference<typeof overview>("overview");

const isRecord = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** list_machines may return an array or an object holding one. */
function machineRows(value: unknown): Row[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (isRecord(value))
    for (const key of ["machines", "items", "data", "results"])
      if (Array.isArray(value[key])) return (value[key] as unknown[]).filter(isRecord);
  return [];
}

const pick = (row: Row, ...keys: string[]) => {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null && row[k] !== "") return row[k];
  return undefined;
};

const show = (v: unknown): string =>
  v === undefined || v === null
    ? "—"
    : typeof v === "object"
      ? Array.isArray(v)
        ? v.map(show).join(", ")
        : Object.entries(v as Row)
            .map(([k, x]) => `${k}: ${show(x)}`)
            .join(", ")
      : String(v);

function statusColor(status: string) {
  const s = status.toLowerCase();
  if (s.includes("run")) return "bg-emerald-400";
  if (s.includes("pause") || s.includes("suspend") || s.includes("stop")) return "bg-amber-400";
  if (s.includes("error") || s.includes("fail")) return "bg-rose-500";
  return "bg-slate-500";
}

function Usage({ usage }: { usage: unknown }) {
  if (usage === null || usage === undefined) return null;
  const entries = isRecord(usage) ? Object.entries(usage) : [["usage", usage] as const];
  return (
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
      {entries.map(([k, v]) => (
        <div key={k} className="rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2">
          <dt className="text-[11px] uppercase tracking-wider text-slate-500">{k.replace(/_/g, " ")}</dt>
          <dd className="text-sm text-slate-200 mt-0.5 break-words">{show(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Machines({ machines }: { machines: unknown }) {
  const rows = machineRows(machines);
  if (rows.length === 0)
    return <p className="text-sm text-slate-500 mt-4">No machines in this workspace.</p>;
  return (
    <div className="mt-4 overflow-x-auto rounded-lg border border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-slate-900 text-slate-400 text-left text-xs uppercase tracking-wider">
          <tr>
            <th className="px-3 py-2">Name</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Template / snapshot</th>
            <th className="px-3 py-2">Size</th>
            <th className="px-3 py-2">Created</th>
            <th className="px-3 py-2">ID</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m, i) => {
            const status = show(pick(m, "status", "state", "phase"));
            return (
              <tr key={show(pick(m, "id", "name")) + i} className="border-t border-slate-800">
                <td className="px-3 py-2 font-medium text-slate-100">{show(pick(m, "name", "id"))}</td>
                <td className="px-3 py-2">
                  <span className="inline-flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${statusColor(status)}`} />
                    {status}
                  </span>
                </td>
                <td className="px-3 py-2 text-slate-300">{show(pick(m, "template", "snapshot", "image"))}</td>
                <td className="px-3 py-2 text-slate-300">{show(pick(m, "size", "machine_type", "type", "resources"))}</td>
                <td className="px-3 py-2 text-slate-400">{show(pick(m, "created_at", "createdAt", "created"))}</td>
                <td className="px-3 py-2 text-slate-500 font-mono text-xs">{show(pick(m, "id"))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function WorkspaceCard({ ws }: { ws: Workspace }) {
  const count = machineRows(ws.machines).length;
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-5">
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-100">{ws.workspace}</h2>
        <span className="text-xs text-slate-500">
          {count} machine{count === 1 ? "" : "s"} · <span className="font-mono">{ws.accountId}</span>
        </span>
      </header>
      {ws.errors.map((e) => (
        <p key={e} className="mt-3 text-sm text-rose-300 bg-rose-950/40 border border-rose-900 rounded-md px-3 py-2">
          {e}
        </p>
      ))}
      <Usage usage={ws.usage} />
      <Machines machines={ws.machines} />
    </section>
  );
}

function App() {
  const [data, setData] = useState<Data>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [updated, setUpdated] = useState<Date>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setData(await client.query(overviewRef, {}, Overview));
      setUpdated(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load InstaBox.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="max-w-5xl mx-auto min-h-dvh px-6 py-10">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">InstaBox</h1>
          <p className="text-sm text-slate-500 mt-1">
            Machines and usage for each InstaBox workspace you linked.
            {updated && ` Updated ${updated.toLocaleTimeString()}.`}
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      </header>
      {error && (
        <p className="mt-6 text-sm text-rose-300 bg-rose-950/40 border border-rose-900 rounded-md px-3 py-2">{error}</p>
      )}
      {data && data.workspaces.length === 0 && (
        <p className="mt-10 text-slate-400">
          No InstaBox accounts linked yet. Link an API key on this app's page in Executor.
        </p>
      )}
      <div className="mt-8 flex flex-col gap-6">
        {data?.workspaces.map((ws) => <WorkspaceCard key={ws.accountId} ws={ws} />)}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
