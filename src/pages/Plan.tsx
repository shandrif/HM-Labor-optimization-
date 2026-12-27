import { useEffect, useMemo, useState } from "react";
import { api, cachedApi, clearApiCache, type User } from "../api";
import { fmt, fmtSar, fmtSigned, planDeltas, ROLE_SHORT, type BranchRow } from "../calc";
import { PLAN_ROLES, runPlan, type PlanStore, type PRole } from "../planner";
import { dialog, Icon, PageSkeleton, toast } from "../ui";

type Tab = "stores" | "moves" | "transfers" | "hires" | "surplus";
const R = ROLE_SHORT as Record<PRole, string>;

export default function Plan({ user }: { user: User }) {
  const [data, setData] = useState<{ branches: BranchRow[]; actions: any[]; upload: any } | null>(null);
  const [pendingActions, setPendingActions] = useState(0);
  const [error, setError] = useState("");
  const [base, setBase] = useState<"projected" | "actual">("projected");
  const [region, setRegion] = useState("");
  const [tab, setTab] = useState<Tab>("stores");
  const [busy, setBusy] = useState(false);
  const canAct = user.role !== "viewer";

  const load = () => {
    cachedApi("/dashboard").then(setData).catch((e) => setError(e.message));
    api("/pending").then((r) => setPendingActions(r.actions)).catch(() => {});
  };
  useEffect(load, []);

  const { plan, byCode, excluded } = useMemo(() => {
    if (!data) return { plan: null, byCode: new Map<string, BranchRow>(), excluded: [] as BranchRow[] };
    const deltas = base === "projected" ? planDeltas(data.actions) : new Map();
    const usable = data.branches.filter((b) => b.act_sm != null && b.opt_sm != null);
    const stores: PlanStore[] = usable.map((b) => {
      const d = deltas.get(b.code);
      const actual = {} as Record<PRole, number>, optimum = {} as Record<PRole, number>;
      for (const r of PLAN_ROLES) {
        actual[r] = Math.max(0, (Number(b[`act_${r}`]) || 0) + (d ? d[r] : 0));
        optimum[r] = Number(b[`opt_${r}`]) || 0;
      }
      return { code: b.code, name: b.name, region: b.region ?? "—", city: b.city ?? "—", actual, optimum };
    });
    return {
      plan: runPlan(stores),
      byCode: new Map(data.branches.map((b) => [b.code, b])),
      excluded: data.branches.filter((b) => b.act_sm == null || b.opt_sm == null),
    };
  }, [data, base]);

  if (error) return <div className="error">{error}</div>;
  if (!data || !plan) return <PageSkeleton kpis={4} />;

  const regions = [...new Set(data.branches.map((b) => b.region).filter(Boolean) as string[])].sort();
  const inRegion = (code: string) => !region || byCode.get(code)?.region === region;
  const stores = plan.stores.filter((s) => inRegion(s.code));
  const transfers = plan.transfers.filter((t) => inRegion(t.to) || inRegion(t.from));
  const t = plan.totals, np = plan.noPromotions;
  const name = (code: string) => byCode.get(code)?.name ?? code;
  const sum = (f: (s: (typeof stores)[number]) => number) => stores.reduce((a, s) => a + f(s), 0);
  const scoped = {
    caToBa: sum((s) => s.caToBa),
    baToTl: sum((s) => s.baToTl),
    tlToSm: sum((s) => s.tlToSm),
    transfers: transfers.reduce((a, x) => a + x.qty, 0),
    hires: sum((s) => s.hireTotal),
    surplus: sum((s) => s.surplusTotal),
    actual: sum((s) => s.actual),
    optimum: sum((s) => s.optimum),
  };

  const buildActions = () => {
    const out: any[] = [];
    for (const s of stores) {
      if (s.caToBa) out.push({ type: "promote", from_branch: s.code, to_branch: s.code, from_role: "ca", to_role: "ba", qty: s.caToBa });
      if (s.baToTl) out.push({ type: "promote", from_branch: s.code, to_branch: s.code, from_role: "ba", to_role: "tl", qty: s.baToTl });
      if (s.tlToSm) out.push({ type: "promote", from_branch: s.code, to_branch: s.code, from_role: "tl", to_role: "sm", qty: s.tlToSm });
      for (const r of PLAN_ROLES) if (s.hire[r]) out.push({ type: "hire", to_branch: s.code, to_role: r, qty: s.hire[r] });
    }
    for (const x of transfers) {
      if (x.kind === "same-role") out.push({ type: "transfer", from_branch: x.from, to_branch: x.to, from_role: x.fromRole, qty: x.qty });
      else out.push({ type: "promote", from_branch: x.from, to_branch: x.to, from_role: x.fromRole, to_role: x.toRole, qty: x.qty });
    }
    return out;
  };

  const createActions = async () => {
    const list = buildActions();
    if (!list.length) return toast("Nothing to create — the plan is already covered");
    const isAdmin = user.role === "admin";
    const ok = await dialog.confirm({
      title: `Create ${list.length} actions${region ? ` for ${region}` : ""}?`,
      message:
        `${scoped.caToBa + scoped.baToTl + scoped.tlToSm} moves and promotions inside stores, ${scoped.transfers} transfers and ${scoped.hires} hires. ` +
        (isAdmin ? "They are approved straight away and count towards projected headcount." : "They go to Admin for approval.") +
        (pendingActions ? ` Note: ${pendingActions} pending actions are not part of this plan.` : ""),
      confirmLabel: "Create actions",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api("/actions/bulk", { method: "POST", json: { actions: list, reason: "Auto plan (labor model)" } });
      toast(`${r.created} actions ${r.approved ? "created and approved" : "sent for approval"}`);
      clearApiCache();
      load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const impact = [
    ["Hires needed", np.hires, t.hires],
    ["   of which Store Managers", np.hireByRole.sm, t.hireByRole.sm],
    ["   of which Team Leaders", np.hireByRole.tl, t.hireByRole.tl],
    ["   of which Baristas", np.hireByRole.ba, t.hireByRole.ba],
    ["   of which Cashiers", np.hireByRole.ca, t.hireByRole.ca],
    ["Surplus left (no taker)", np.surplus, t.surplus],
    ["Headcount after plan", np.actualAfterPlan, t.actualAfterPlan],
  ] as const;

  return (
    <div className="page">
      <div className="pagehead">
        <div>
          <div className="eyebrow">Auto plan · labor model</div>
          <h1>Headcount plan</h1>
          <p>
            Closes each store’s gap to optimum in five steps: cashiers to baristas inside the store, transfers of the same role
            (same city, then same region), promotions inside the store, transfers in for promotion, then hires.
          </p>
        </div>
        <div className="headactions">
          {canAct && (
            <button className="primary" disabled={busy} onClick={createActions}>
              <Icon name="plus" />
              Create actions
            </button>
          )}
        </div>
      </div>

      <div className="filters" style={{ marginBottom: 16 }}>
        <div className="seg" style={{ marginBottom: 0 }}>
          <button className={base === "projected" ? "on" : ""} onClick={() => setBase("projected")}>
            Actual + approved actions
          </button>
          <button className={base === "actual" ? "on" : ""} onClick={() => setBase("actual")}>
            Actual only
          </button>
        </div>
        <select value={region} onChange={(e) => setRegion(e.target.value)}>
          <option value="">All regions</option>
          {regions.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <span className="muted small">
          Headcount: {data.upload?.period_label ?? "none uploaded"}
          {excluded.length ? ` · ${excluded.length} stores without headcount or optimum are left out` : ""}
        </span>
      </div>

      <section className="kpis">
        <div className="kpi accent">
          <div className="label">Hires needed</div>
          <div className="value">{fmt(scoped.hires)}</div>
          <div className="sub">
            <span className="delta zero">−{fmt(np.hires - t.hires)}</span> saved by promoting from within
          </div>
        </div>
        <div className="kpi">
          <div className="label">Moves & promotions in store</div>
          <div className="value">{fmt(scoped.caToBa + scoped.baToTl + scoped.tlToSm)}</div>
          <div className="sub">
            CA→BA {scoped.caToBa} · BA→TL {scoped.baToTl} · TL→SM {scoped.tlToSm}
          </div>
        </div>
        <div className="kpi">
          <div className="label">Transfers between stores</div>
          <div className="value">{fmt(scoped.transfers)}</div>
          <div className="sub">
            {fmt(t.transfersSameRole)} same role · {fmt(t.transfersForPromotion)} promoted on arrival
          </div>
        </div>
        <div className="kpi">
          <div className="label">Surplus left (no taker)</div>
          <div className={`value ${scoped.surplus ? "over" : "ok"}`}>{fmt(scoped.surplus)}</div>
          <div className="sub">
            HC after plan {fmt(scoped.actual + scoped.hires)} vs optimum {fmt(scoped.optimum)}
          </div>
        </div>
      </section>

      {pendingActions > 0 && base === "projected" && (
        <div className="notice" style={{ background: "var(--over-soft)", color: "var(--over)" }}>
          {pendingActions} pending action{pendingActions === 1 ? " is" : "s are"} not counted until approved.
        </div>
      )}

      <section className="card flush reveal">
        <div className="cardhead">
          <div>
            <h2>Impact — hiring from outside only vs promoting from within first</h2>
            <div className="sub">All regions</div>
          </div>
        </div>
        <div className="tablewrap">
          <table className="roles">
            <thead>
              <tr>
                <th>Measure</th>
                <th className="num">Transfers only</th>
                <th className="num">With promotions</th>
                <th className="num">Change</th>
              </tr>
            </thead>
            <tbody>
              {impact.map(([label, a, b]) => (
                <tr key={label} className={label.startsWith(" ") ? "" : "total"}>
                  <td style={{ whiteSpace: "pre" }}>{label}</td>
                  <td className="num">{fmt(a)}</td>
                  <td className="num">{fmt(b)}</td>
                  <td className={`num b ${b - a < 0 ? "ok" : b - a > 0 ? "short" : ""}`}>{b - a === 0 ? "0" : fmtSigned(b - a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card flush reveal">
        <div className="toolbar">
          <div className="seg" style={{ marginBottom: 0, flexWrap: "wrap" }}>
            {(
              [
                ["stores", "Store view"],
                ["moves", "Inside the store"],
                ["transfers", "Transfers"],
                ["hires", "Hires"],
                ["surplus", "Surplus"],
              ] as [Tab, string][]
            ).map(([k, l]) => (
              <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="tablewrap tall">
          {tab === "stores" && (
            <table className="grid">
              <thead>
                <tr>
                  <th>Store</th>
                  <th className="num">Actual</th>
                  <th className="num">Optimum</th>
                  <th className="num">Gap</th>
                  <th className="num">Moves</th>
                  <th className="num">Out</th>
                  <th className="num">In</th>
                  <th className="num">Hire</th>
                  <th className="num">Surplus</th>
                  <th className="num">Sales/emp now</th>
                  <th className="num">at optimum</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {stores.map((s) => {
                  const b = byCode.get(s.code)!;
                  const moves = s.caToBa + s.baToTl + s.tlToSm;
                  const gap = s.actual - s.optimum;
                  const what = [
                    moves && `${moves} move${moves > 1 ? "s" : ""}`,
                    s.out && `send ${s.out}`,
                    s.in && `take in ${s.in}`,
                    s.hireTotal && `hire ${s.hireTotal}`,
                    s.surplusTotal && `${s.surplusTotal} surplus`,
                  ].filter(Boolean);
                  return (
                    <tr key={s.code} className="click" onClick={() => (window.location.hash = `/branch/${encodeURIComponent(s.code)}`)}>
                      <td>
                        <div className="branchcell">
                          <span className="code">{s.code}</span>
                          <div>
                            <div className="name">{b.name}</div>
                            <div className="sub">{[b.city, b.ops_lead && `ROM ${b.ops_lead}`].filter(Boolean).join(" · ")}</div>
                          </div>
                        </div>
                      </td>
                      <td className="num">{s.actual}</td>
                      <td className="num">{s.optimum}</td>
                      <td className={`num b ${gap > 0 ? "over" : gap < 0 ? "short" : "ok"}`}>{gap ? fmtSigned(gap) : "0"}</td>
                      <td className="num">{moves || "—"}</td>
                      <td className="num">{s.out || "—"}</td>
                      <td className="num">{s.in || "—"}</td>
                      <td className={`num ${s.hireTotal ? "short b" : ""}`}>{s.hireTotal || "—"}</td>
                      <td className={`num ${s.surplusTotal ? "over b" : ""}`}>{s.surplusTotal || "—"}</td>
                      <td className="num">{fmtSar(s.actual && b.ads ? b.ads / s.actual : null)}</td>
                      <td className="num">{fmtSar(s.optimum && b.ads ? b.ads / s.optimum : null)}</td>
                      <td className="small">{what.length ? what.join(" · ") : <span className="ok">On optimum</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {tab === "moves" && (
            <SimpleTable
              head={["Store", "City", "Cashier → Barista", "Barista → TL", "TL → Store Mgr", "Total"]}
              rows={stores
                .filter((s) => s.caToBa + s.baToTl + s.tlToSm)
                .map((s) => [storeCell(s.code, name), byCode.get(s.code)?.city, s.caToBa || "—", s.baToTl || "—", s.tlToSm || "—", s.caToBa + s.baToTl + s.tlToSm])}
              empty="No moves inside stores."
              num={[2, 3, 4, 5]}
            />
          )}
          {tab === "transfers" && (
            <SimpleTable
              head={["From (sends)", "To (receives)", "Role", "Heads", "Match"]}
              rows={transfers.map((x) => [
                storeCell(x.from, name),
                storeCell(x.to, name),
                x.kind === "same-role" ? R[x.fromRole] : `${R[x.fromRole]} → ${R[x.toRole]} on arrival`,
                x.qty,
                x.scope === "city" ? "Same city" : "Same region",
              ])}
              empty="No transfers needed."
              num={[3]}
            />
          )}
          {tab === "hires" && (
            <SimpleTable
              head={["Store", "City", "Store Mgr", "Team Leader", "Barista", "Cashier", "Cleaner", "Total"]}
              rows={stores
                .filter((s) => s.hireTotal)
                .map((s) => [storeCell(s.code, name), byCode.get(s.code)?.city, ...PLAN_ROLES.map((r) => s.hire[r] || "—"), s.hireTotal])}
              empty="No hires needed."
              num={[2, 3, 4, 5, 6, 7]}
            />
          )}
          {tab === "surplus" && (
            <SimpleTable
              head={["Store", "City", "Store Mgr", "Team Leader", "Barista", "Cashier", "Cleaner", "Total"]}
              rows={stores
                .filter((s) => s.surplusTotal)
                .map((s) => [storeCell(s.code, name), byCode.get(s.code)?.city, ...PLAN_ROLES.map((r) => s.surplus[r] || "—"), s.surplusTotal])}
              empty="No surplus left."
              num={[2, 3, 4, 5, 6, 7]}
              note="Heads above optimum with no store short of that role in the same region (mostly cleaners): review, release or hold for new openings."
            />
          )}
        </div>
      </section>
    </div>
  );
}

function storeCell(code: string, name: (c: string) => string) {
  return (
    <a href={`#/branch/${encodeURIComponent(code)}`} className="branchcell" style={{ color: "inherit", minWidth: 180 }}>
      <span className="code">{code}</span>
      <span>{name(code)}</span>
    </a>
  );
}

function SimpleTable({ head, rows, empty, note, num }: { head: string[]; rows: any[][]; empty: string; note?: string; num: number[] }) {
  return (
    <>
      {note && rows.length > 0 && (
        <p className="muted small" style={{ padding: "12px 24px 0" }}>
          {note}
        </p>
      )}
      <table className="grid">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} className={num.includes(i) ? "num" : ""}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} className={num.includes(j) ? "num" : ""}>
                  {v ?? "—"}
                </td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={head.length} className="center-text">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
