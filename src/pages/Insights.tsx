import { useEffect, useMemo, useState } from "react";
import { api, cachedApi, clearApiCache, type User } from "../api";
import { fmt, fmtSar, fmtSigned, type BranchRow } from "../calc";
import { PageSkeleton, toast } from "../ui";

type Dim = "category" | "region" | "rom" | "am" | "city" | "type" | "tier" | "hours";
const DIMS: [Dim, string][] = [
  ["category", "Sales category"],
  ["region", "Region"],
  ["rom", "Regional Ops Manager"],
  ["am", "Area Manager"],
  ["city", "City"],
  ["type", "Store type"],
  ["tier", "Size tier"],
  ["hours", "Working hours"],
];
const DEFAULT_BANDS = [25000, 20000, 15000, 10000];

type Agg = {
  key: string;
  stores: number;
  dt: number;
  ndt: number;
  sales: number;
  tc: number;
  actual: number;
  optimum: number;
  cleaners: number;
};

const ROLES = ["sm", "tl", "ba", "ca", "cl"] as const;
const k = (n: number) => `${Math.round(n / 1000)}K`;

function bandLabel(b: number[], ads: number) {
  if (!ads) return "No sales data";
  if (ads >= b[0]) return `A  (≥ ${k(b[0])})`;
  if (ads >= b[1]) return `B  (${k(b[1])} – ${k(b[0])})`;
  if (ads >= b[2]) return `C  (${k(b[2])} – ${k(b[1])})`;
  if (ads >= b[3]) return `D  (${k(b[3])} – ${k(b[2])})`;
  return `E  (< ${k(b[3])})`;
}

function metrics(a: Agg) {
  return {
    apc: a.tc ? a.sales / a.tc : null,
    gap: a.actual - a.optimum,
    salesEmpAct: a.actual ? a.sales / a.actual : null,
    salesEmpOpt: a.optimum ? a.sales / a.optimum : null,
    tcEmp: a.actual - a.cleaners > 0 ? a.tc / (a.actual - a.cleaners) : null,
  };
}

export default function Insights({ user }: { user: User }) {
  const [data, setData] = useState<{ branches: BranchRow[]; upload: any } | null>(null);
  const [bands, setBands] = useState<number[]>(DEFAULT_BANDS);
  const [dim, setDim] = useState<Dim>("category");
  const [editBands, setEditBands] = useState<string[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    cachedApi("/dashboard").then(setData).catch((e) => setError(e.message));
    cachedApi("/settings")
      .then((r) => Array.isArray(r.settings?.sales_bands) && setBands(r.settings.sales_bands))
      .catch(() => {});
  }, []);

  const { total, groups } = useMemo(() => {
    const empty = (key: string): Agg => ({ key, stores: 0, dt: 0, ndt: 0, sales: 0, tc: 0, actual: 0, optimum: 0, cleaners: 0 });
    const total = empty("Total");
    const map = new Map<string, Agg>();
    for (const b of data?.branches ?? []) {
      if (!b.region) continue; // like the sheet: every store with a Region
      const key =
        dim === "category" ? bandLabel(bands, Number(b.ads) || 0)
        : dim === "region" ? b.region
        : dim === "rom" ? b.ops_lead ?? "—"
        : dim === "am" ? b.area_manager ?? "—"
        : dim === "city" ? b.city ?? "—"
        : dim === "type" ? b.store_type ?? "—"
        : dim === "tier" ? b.size_tier ?? "—"
        : b.working_hours != null ? `${b.working_hours}h` : "—";
      const g = map.get(key) ?? empty(key);
      const actual = ROLES.reduce((t, r) => t + (Number(b[`act_${r}`]) || 0), 0);
      const optimum = ROLES.reduce((t, r) => t + (Number(b[`opt_${r}`]) || 0), 0);
      for (const a of [g, total]) {
        a.stores++;
        if (b.store_type === "DT") a.dt++;
        if (b.store_type === "NDT") a.ndt++;
        a.sales += Number(b.ads) || 0;
        a.tc += Number(b.atc) || 0;
        a.actual += actual;
        a.optimum += optimum;
        a.cleaners += Number(b.act_cl) || 0;
      }
      map.set(key, g);
    }
    let groups = [...map.values()];
    groups.sort((a, b) =>
      dim === "category" ? a.key.localeCompare(b.key) : dim === "hours" ? parseFloat(b.key) - parseFloat(a.key) : a.key.localeCompare(b.key),
    );
    return { total, groups };
  }, [data, dim, bands]);

  if (error) return <div className="error">{error}</div>;
  if (!data) return <PageSkeleton kpis={4} />;

  const m = metrics(total);
  const maxGap = Math.max(1, ...groups.map((g) => Math.abs(g.actual - g.optimum)));
  const maxEmp = Math.max(1, ...groups.map((g) => Math.max(metrics(g).salesEmpAct ?? 0, metrics(g).salesEmpOpt ?? 0)));

  const saveBands = async () => {
    try {
      const r = await api("/settings/sales_bands", { method: "PUT", json: { bands: editBands!.map(Number) } });
      setBands(r.bands);
      setEditBands(null);
      clearApiCache();
      toast("Sales categories updated");
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <div className="eyebrow">Executive summary · {data.upload?.period_label ?? "no headcount uploaded"}</div>
          <h1>Labor, sales & productivity</h1>
          <p>Sales per employee, transactions per employee and the gap to optimum, by any grouping.</p>
        </div>
      </div>

      <section className="kpis">
        <div className="kpi accent">
          <div className="label">Sales / day / employee</div>
          <div className="value">{fmtSar(m.salesEmpAct)}</div>
          <div className="sub">at optimum {fmtSar(m.salesEmpOpt)}</div>
        </div>
        <div className="kpi">
          <div className="label">Sales / day</div>
          <div className="value">{fmt(total.sales)}</div>
          <div className="sub">
            {fmt(total.stores)} stores · APC {m.apc ? m.apc.toFixed(1) : "—"} SAR
          </div>
        </div>
        <div className="kpi">
          <div className="label">Transactions / day</div>
          <div className="value">{fmt(total.tc)}</div>
          <div className="sub">{m.tcEmp ? m.tcEmp.toFixed(1) : "—"} per employee (excl. cleaners)</div>
        </div>
        <div className="kpi">
          <div className="label">Gap (actual − optimum)</div>
          <div className={`value ${m.gap > 0 ? "over" : m.gap < 0 ? "short" : "ok"}`}>{fmtSigned(m.gap)}</div>
          <div className="sub">
            {fmt(total.actual)} actual · {fmt(total.optimum)} optimum
          </div>
        </div>
      </section>

      <section className="card flush">
        <div className="toolbar">
          <div className="filters">
            <select value={dim} onChange={(e) => setDim(e.target.value as Dim)} aria-label="Group by">
              {DIMS.map(([v, l]) => (
                <option key={v} value={v}>
                  By {l.toLowerCase()}
                </option>
              ))}
            </select>
            {dim === "category" && user.role === "admin" && !editBands && (
              <button className="ghost sm" onClick={() => setEditBands(bands.map(String))}>
                Edit category limits
              </button>
            )}
          </div>
          {editBands && (
            <div className="filters panel">
              {["A from", "B from", "C from", "D from"].map((l, i) => (
                <label key={l} style={{ margin: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {l}
                  <input
                    type="number"
                    style={{ width: 110 }}
                    value={editBands[i]}
                    onChange={(e) => setEditBands(editBands.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                </label>
              ))}
              <button className="primary sm" onClick={saveBands}>
                Save
              </button>
              <button className="ghost sm" onClick={() => setEditBands(null)}>
                Cancel
              </button>
              <span className="muted small">E is everything below D (sales per day, SAR)</span>
            </div>
          )}
        </div>
        <div className="tablewrap">
          <table className="grid">
            <thead>
              <tr>
                <th>{DIMS.find(([v]) => v === dim)![1]}</th>
                <th className="num">Stores</th>
                <th className="num">DT</th>
                <th className="num">NDT</th>
                <th className="num">Sales / day</th>
                <th className="num">Avg ADS / store</th>
                <th className="num">TC / day</th>
                <th className="num">APC</th>
                <th className="num">Actual HC</th>
                <th className="num">Optimum HC</th>
                <th className="num">Gap</th>
                <th className="num">Sales/day/emp</th>
                <th className="num">at optimum</th>
                <th className="num">TC/day/emp</th>
              </tr>
            </thead>
            <tbody>
              {[...groups, total].map((g) => {
                const x = metrics(g);
                const isTotal = g === total;
                return (
                  <tr key={g.key} style={isTotal ? { fontWeight: 620 } : undefined}>
                    <td style={{ whiteSpace: "pre" }}>{g.key}</td>
                    <td className="num">{g.stores}</td>
                    <td className="num">{g.dt}</td>
                    <td className="num">{g.ndt}</td>
                    <td className="num">{fmt(g.sales)}</td>
                    <td className="num">{fmt(g.stores ? g.sales / g.stores : null)}</td>
                    <td className="num">{fmt(g.tc)}</td>
                    <td className="num">{x.apc ? x.apc.toFixed(1) : "—"}</td>
                    <td className="num">{fmt(g.actual)}</td>
                    <td className="num">{fmt(g.optimum)}</td>
                    <td className={`num b ${x.gap > 0 ? "over" : x.gap < 0 ? "short" : "ok"}`}>{x.gap ? fmtSigned(x.gap) : "0"}</td>
                    <td className="num">{fmtSar(x.salesEmpAct)}</td>
                    <td className="num">{fmtSar(x.salesEmpOpt)}</td>
                    <td className="num">{x.tcEmp ? x.tcEmp.toFixed(1) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="legend" style={{ padding: "0 24px 20px" }}>
          <span>APC = sales ÷ transactions</span>
          <span>TC/day/emp = transactions ÷ (actual HC − cleaners)</span>
          <span>Gap + = over optimum</span>
        </div>
      </section>

      <div className="two reveal">
        <section className="card">
          <div className="cardhead">
            <h2>Gap to optimum</h2>
            <span className="muted small">heads over (+) / under (−)</span>
          </div>
          <div className="bars">
            {groups.map((g) => {
              const gap = g.actual - g.optimum;
              return (
                <div className="bar-row" key={g.key}>
                  <span className="bar-label" title={g.key}>
                    {g.key}
                  </span>
                  <span className="bar-track diverging">
                    <i
                      className={gap >= 0 ? "pos" : "neg"}
                      style={{ width: `${(Math.abs(gap) / maxGap) * 50}%`, [gap >= 0 ? "left" : "right"]: "50%" } as any}
                    />
                  </span>
                  <span className={`bar-val ${gap > 0 ? "over" : gap < 0 ? "short" : "ok"}`}>{fmtSigned(gap)}</span>
                </div>
              );
            })}
          </div>
        </section>
        <section className="card">
          <div className="cardhead">
            <h2>Sales per employee</h2>
            <span className="muted small">
              <i className="swatch act" /> now <i className="swatch opt" /> at optimum
            </span>
          </div>
          <div className="bars">
            {groups.map((g) => {
              const x = metrics(g);
              return (
                <div className="bar-row" key={g.key}>
                  <span className="bar-label" title={g.key}>
                    {g.key}
                  </span>
                  <span className="bar-track stacked">
                    <i className="act" style={{ width: `${((x.salesEmpAct ?? 0) / maxEmp) * 100}%` }} />
                    <i className="opt" style={{ width: `${((x.salesEmpOpt ?? 0) / maxEmp) * 100}%` }} />
                  </span>
                  <span className="bar-val">{fmtSar(x.salesEmpAct)}</span>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
