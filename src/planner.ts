/**
 * Headcount action planner — a faithful port of the "Plan_Calc" engine in the
 * Labor Working Sheet (YR26). Order of steps:
 *   1) inside the store: surplus cashiers become baristas
 *   2) transfer surplus to stores short of the same role (same city first, then same region)
 *   3) promote inside the store: TL → SM, BA → TL (with CA → BA backfill chains)
 *   4) transfer a spare person in from the region and promote on arrival (SM first, then TL)
 *   5) hire what is still missing; what is left over is surplus to review
 * Stores are processed in list order (sheet row order); matching is first-come, first-served.
 */
export const PLAN_ROLES = ["sm", "tl", "ba", "ca", "cl"] as const;
export type PRole = (typeof PLAN_ROLES)[number];
type Vec = Record<PRole, number>;

export type PlanStore = {
  code: string;
  name: string;
  region: string;
  city: string;
  actual: Vec;
  optimum: Vec;
};

export type Transfer = {
  from: string;
  to: string;
  fromRole: PRole;
  toRole: PRole; // = fromRole for same-role transfers; SM/TL when promoted on arrival
  qty: number;
  scope: "city" | "region";
  kind: "same-role" | "promotion";
};

export type StorePlan = {
  code: string;
  actual: number;
  optimum: number;
  caToBa: number; // cashier → barista moves inside the store
  baToTl: number;
  tlToSm: number;
  out: number; // heads transferred out
  in: number; // heads transferred in (any)
  promoIn: number; // of which promoted on arrival
  hire: Vec;
  surplus: Vec;
  hireTotal: number;
  surplusTotal: number;
};

export type PlanResult = {
  stores: StorePlan[];
  transfers: Transfer[];
  totals: {
    caToBa: number;
    baToTl: number;
    tlToSm: number;
    transfersSameRole: number;
    transfersForPromotion: number;
    hires: number;
    surplus: number;
    actual: number;
    optimum: number;
    actualAfterPlan: number;
    hireByRole: Vec;
    surplusByRole: Vec;
  };
  /** the same plan without promotions (steps 1, 2 and 5 only) */
  noPromotions: { hires: number; surplus: number; hireByRole: Vec; surplusByRole: Vec; actualAfterPlan: number };
};

const zero = (): Vec => ({ sm: 0, tl: 0, ba: 0, ca: 0, cl: 0 });
const pos = (n: number) => Math.max(0, n);
const neg = (n: number) => Math.max(0, -n);

/**
 * First-come, first-served matching inside groups (city or region).
 * Returns per-store IN/OUT and the sender→receiver pairs.
 */
function matchGroups(
  stores: PlanStore[],
  key: (s: PlanStore) => string,
  surplus: number[],
  deficit: number[],
) {
  const n = stores.length;
  const IN = new Array<number>(n).fill(0);
  const OUT = new Array<number>(n).fill(0);
  const pairs: { from: number; to: number; qty: number }[] = [];
  const groups = new Map<string, number[]>();
  stores.forEach((s, i) => {
    const k = key(s);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(i);
  });
  for (const idx of groups.values()) {
    const senders = idx.filter((i) => surplus[i] > 0).map((i) => ({ i, left: surplus[i] }));
    const receivers = idx.filter((i) => deficit[i] > 0).map((i) => ({ i, left: deficit[i] }));
    let a = 0, b = 0;
    while (a < senders.length && b < receivers.length) {
      const q = Math.min(senders[a].left, receivers[b].left);
      pairs.push({ from: senders[a].i, to: receivers[b].i, qty: q });
      OUT[senders[a].i] += q;
      IN[receivers[b].i] += q;
      senders[a].left -= q;
      receivers[b].left -= q;
      if (!senders[a].left) a++;
      if (!receivers[b].left) b++;
    }
  }
  return { IN, OUT, pairs };
}

export function runPlan(stores: PlanStore[]): PlanResult {
  const n = stores.length;
  const transfers: Transfer[] = [];
  const S0 = stores.map((s) => {
    const v = zero();
    for (const r of PLAN_ROLES) v[r] = (s.actual[r] || 0) - (s.optimum[r] || 0);
    return v;
  });

  // 1) cashiers → baristas inside the store
  const m1 = S0.map((v) => Math.min(pos(v.ca), neg(v.ba)));
  const S1 = S0.map((v, i) => ({ ...v, ba: v.ba + m1[i], ca: v.ca - m1[i] }));

  // 2) same-role transfers: city pass, then region pass, per role
  const S2 = S1.map((v) => ({ ...v }));
  const inSame = new Array<number>(n).fill(0);
  const outSame = new Array<number>(n).fill(0);
  for (const r of PLAN_ROLES) {
    for (const scope of ["city", "region"] as const) {
      const cur = S2.map((v) => v[r]);
      const m = matchGroups(stores, (s) => (scope === "city" ? s.city : s.region), cur.map(pos), cur.map(neg));
      for (let i = 0; i < n; i++) {
        S2[i][r] += m.IN[i] - m.OUT[i];
        inSame[i] += m.IN[i];
        outSame[i] += m.OUT[i];
      }
      for (const p of m.pairs)
        transfers.push({ from: stores[p.from].code, to: stores[p.to].code, fromRole: r, toRole: r, qty: p.qty, scope, kind: "same-role" });
    }
  }

  // 3) promotions inside the store
  const S3: Vec[] = [];
  const moves = stores.map(() => ({ caToBa: 0, baToTl: 0, tlToSm: 0 }));
  for (let i = 0; i < n; i++) {
    const v = S2[i], o = stores[i].optimum;
    const dS = neg(v.sm), dT = neg(v.tl), dB = neg(v.ba);
    const sT = pos(v.tl), sB = pos(v.ba), sC = pos(v.ca);
    const nT = (o.tl || 0) + v.tl; // team leaders now in the store
    const nB = (o.ba || 0) + v.ba; // baristas now in the store
    const p1 = Math.min(dS, sT); // spare TL → SM
    const p2 = nT >= 1 ? Math.min(dS - p1, sB) : 0; // TL → SM, spare BA → TL
    const p3 = nT >= 1 && nB >= 1 ? Math.min(dS - p1 - p2, sC) : 0; // TL → SM, BA → TL, spare CA → BA
    const q1 = Math.min(dT, sB - p2); // spare BA → TL
    const q2 = nB >= 1 ? Math.min(dT - q1, sC - p3) : 0; // BA → TL, spare CA → BA
    const r1 = Math.min(dB, sC - p3 - q2); // spare CA → BA
    S3.push({
      sm: v.sm + p1 + p2 + p3,
      tl: v.tl - p1 + q1 + q2,
      ba: v.ba - p2 - q1 + r1,
      ca: v.ca - p3 - q2 - r1,
      cl: v.cl,
    });
    moves[i] = { caToBa: m1[i] + p3 + q2 + r1, baToTl: p2 + p3 + q1 + q2, tlToSm: p1 + p2 + p3 };
  }

  // 4a) store-manager gaps: a spare TL/BA/CA from the region moves in and is promoted to SM
  const needS = S3.map((v) => neg(v.sm));
  const donorS = S3.map((v) => pos(v.tl) + pos(v.ba) + pos(v.ca));
  const mS = matchGroups(stores, (s) => s.region, donorS, needS);
  const S3b = S3.map((v) => ({ ...v }));
  // donors give TLs first, then baristas, then cashiers
  const giveS = S3.map((v, i) => {
    const t = Math.min(pos(v.tl), mS.OUT[i]);
    const b = Math.min(pos(v.ba), mS.OUT[i] - t);
    return { tl: t, ba: b, ca: mS.OUT[i] - t - b };
  });
  for (let i = 0; i < n; i++) {
    S3b[i].sm += mS.IN[i];
    S3b[i].tl -= giveS[i].tl;
    S3b[i].ba -= giveS[i].ba;
    S3b[i].ca -= giveS[i].ca;
  }
  pairsByRole(mS.pairs, giveS, ["tl", "ba", "ca"], "sm");

  // 4b) team-leader gaps: a spare BA/CA from the region moves in and is promoted to TL
  const needT = S3b.map((v) => neg(v.tl));
  const donorT = S3b.map((v) => pos(v.ba) + pos(v.ca));
  const mT = matchGroups(stores, (s) => s.region, donorT, needT);
  const giveT = S3b.map((v, i) => {
    const b = Math.min(pos(v.ba), mT.OUT[i]);
    return { tl: 0, ba: b, ca: mT.OUT[i] - b };
  });
  const S4 = S3b.map((v, i) => ({ ...v, tl: v.tl + mT.IN[i], ba: v.ba - giveT[i].ba, ca: v.ca - giveT[i].ca }));
  pairsByRole(mT.pairs, giveT, ["ba", "ca"], "tl");

  function pairsByRole(
    pairs: { from: number; to: number; qty: number }[],
    give: { tl: number; ba: number; ca: number }[],
    order: ("tl" | "ba" | "ca")[],
    toRole: PRole,
  ) {
    // split each donor's outgoing heads by role, in the order the donor gives them
    const left = give.map((g) => ({ ...g }));
    for (const p of pairs) {
      let q = p.qty;
      for (const r of order) {
        const take = Math.min(q, left[p.from][r]);
        if (take > 0) {
          transfers.push({ from: stores[p.from].code, to: stores[p.to].code, fromRole: r, toRole, qty: take, scope: "region", kind: "promotion" });
          left[p.from][r] -= take;
          q -= take;
        }
      }
    }
  }

  // 5) hires and surplus
  const result: StorePlan[] = stores.map((s, i) => {
    const hire = zero(), surplus = zero();
    for (const r of PLAN_ROLES) {
      hire[r] = neg(S4[i][r]);
      surplus[r] = pos(S4[i][r]);
    }
    const sum = (v: Vec) => PLAN_ROLES.reduce((t, r) => t + v[r], 0);
    return {
      code: s.code,
      actual: sum(s.actual as Vec),
      optimum: sum(s.optimum as Vec),
      ...moves[i],
      out: outSame[i] + mS.OUT[i] + mT.OUT[i],
      in: inSame[i] + mS.IN[i] + mT.IN[i],
      promoIn: mS.IN[i] + mT.IN[i],
      hire,
      surplus,
      hireTotal: sum(hire),
      surplusTotal: sum(surplus),
    };
  });

  const add = (f: (s: StorePlan) => number) => result.reduce((t, s) => t + f(s), 0);
  const byRole = (f: (s: StorePlan) => Vec) => {
    const v = zero();
    for (const s of result) for (const r of PLAN_ROLES) v[r] += f(s)[r];
    return v;
  };
  const actual = add((s) => s.actual), optimum = add((s) => s.optimum), hires = add((s) => s.hireTotal);

  const npHire = zero(), npSurplus = zero();
  for (const v of S2) for (const r of PLAN_ROLES) {
    npHire[r] += neg(v[r]);
    npSurplus[r] += pos(v[r]);
  }
  const npHires = PLAN_ROLES.reduce((t, r) => t + npHire[r], 0);

  return {
    stores: result,
    transfers,
    totals: {
      caToBa: add((s) => s.caToBa),
      baToTl: add((s) => s.baToTl),
      tlToSm: add((s) => s.tlToSm),
      transfersSameRole: inSame.reduce((a, b) => a + b, 0),
      transfersForPromotion: add((s) => s.promoIn),
      hires,
      surplus: add((s) => s.surplusTotal),
      actual,
      optimum,
      actualAfterPlan: actual + hires,
      hireByRole: byRole((s) => s.hire),
      surplusByRole: byRole((s) => s.surplus),
    },
    noPromotions: {
      hires: npHires,
      surplus: PLAN_ROLES.reduce((t, r) => t + npSurplus[r], 0),
      hireByRole: npHire,
      surplusByRole: npSurplus,
      actualAfterPlan: actual + npHires,
    },
  };
}
