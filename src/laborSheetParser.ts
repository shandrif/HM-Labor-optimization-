// Reads the "Labor Working Sheet" workbook (sheet "Work_Sheet") into store rows.
// Columns are found by their header text, so inserted/moved columns don't break the import.

export type SheetStore = {
  code: string;
  name: string;
  region: string | null;
  city: string | null;
  area_manager: string | null;
  rom: string | null;
  working_hours: number | null;
  ads: number;
  atc: number;
  size_tier: string | null;
  floors: number | null;
  toilets: number | null;
  store_type: string | null;
  budget: number[];
  actual: number[];
  optimum: number[];
  sort_order: number;
  generatedCode?: boolean;
};

export type ParsedSheet = { stores: SheetStore[]; periodLabel: string; skipped: number };

const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const ROLE_ORDER = ["SM", "TL", "BA", "CA", "CL"];

export async function parseLaborSheet(file: File): Promise<ParsedSheet> {
  const { default: readXlsxFile, readSheetNames } = await import("read-excel-file");
  const sheets = await readSheetNames(file);
  const wsName = sheets.find((n) => /^work[_ ]?sheet$/i.test(n.trim()));
  if (!wsName) throw new Error('This file has no "Work_Sheet" tab. Upload the Labor Working Sheet workbook.');
  const grid = await readXlsxFile(file, { sheet: wsName });

  const headerIdx = grid.findIndex((row) => row.some((c) => /^branch name$/i.test(norm(c))));
  if (headerIdx < 0) throw new Error('Could not find the header row ("Branch Name") in Work_Sheet.');
  const header = grid[headerIdx].map(norm);
  const col = (...names: string[]) => header.findIndex((h) => names.some((n) => h.toLowerCase() === n.toLowerCase()));
  const roleCols = (group: RegExp) =>
    ROLE_ORDER.map((r) => header.findIndex((h) => new RegExp(`^${group.source}\\s*${r}$`, "i").test(h)));

  const c = {
    name: col("Branch Name"),
    code: col("ID"),
    region: col("Region"),
    city: col("City"),
    am: col("AM", "Area Manager"),
    rom: col("ROM", "Ops", "Regional Ops Manager"),
    hours: col("Working Hours"),
    ads: col("ADS"),
    atc: col("ATC"),
    tier: col("Size Tier", "Size"),
    floors: col("Floors"),
    toilets: col("Toilets"),
    type: col("Type"),
  };
  const budget = roleCols(/budget/), actual = roleCols(/actual/), optimum = roleCols(/optim(?:um)?/);
  const missing = [
    ...Object.entries({ "Branch Name": c.name, Region: c.region, ADS: c.ads }).filter(([, i]) => i < 0).map(([k]) => k),
    ...(actual.includes(-1) ? ["Actual SM…CL"] : []),
    ...(optimum.includes(-1) ? ["Optimum SM…CL"] : []),
  ];
  if (missing.length) throw new Error(`Work_Sheet is missing columns: ${missing.join(", ")}`);

  const txt = (row: unknown[], i: number) => (i < 0 ? null : norm(row[i]) || null);
  const num = (row: unknown[], i: number) => {
    if (i < 0) return null;
    const v = row[i];
    const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  const counts = (row: unknown[], cols: number[]) => cols.map((i) => (i < 0 ? 0 : Math.max(0, Math.round(num(row, i) ?? 0))));

  const stores: SheetStore[] = [];
  let skipped = 0;
  grid.slice(headerIdx + 1).forEach((row, k) => {
    const region = txt(row, c.region);
    const name = txt(row, c.name);
    if (!region || !name) {
      if (name) skipped++; // pipeline / events rows have no region
      return;
    }
    let code = txt(row, c.code);
    let generatedCode = false;
    if (!code) {
      code = "NEW-" + name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
      generatedCode = true;
    }
    // names in the sheet repeat the ID ("B26 Buraidah, Rehab", "123 Jeaddh Ubhor"): show it once
    const digits = code.replace(/^B/i, "").replace(/^0+/, "");
    const cleanName = (digits && !generatedCode
      ? name.replace(new RegExp(`^B?0*${digits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[-,:،]?\\s*`, "i"), "")
      : name
    ).trim() || name;
    stores.push({
      code,
      name: cleanName,
      region,
      city: txt(row, c.city),
      area_manager: txt(row, c.am),
      rom: txt(row, c.rom),
      working_hours: num(row, c.hours),
      ads: num(row, c.ads) ?? 0,
      atc: num(row, c.atc) ?? 0,
      size_tier: txt(row, c.tier),
      floors: num(row, c.floors),
      toilets: num(row, c.toilets),
      store_type: txt(row, c.type),
      budget: counts(row, budget),
      actual: counts(row, actual),
      optimum: counts(row, optimum),
      sort_order: k + 1,
      generatedCode,
    });
  });
  if (!stores.length) throw new Error("No store rows with a Region were found in Work_Sheet.");

  // "Actual HC = Headcount 13–19 Dec" in the Summary tab gives the snapshot label
  let periodLabel = `Labor sheet ${new Date().toISOString().slice(0, 10)}`;
  const sumName = sheets.find((n) => n.trim().toLowerCase() === "summary");
  if (sumName) {
    try {
      const sum = await readXlsxFile(file, { sheet: sumName });
      const text = sum.slice(0, 5).flat().map(norm).join(" ");
      const m = text.match(/Actual HC\s*=\s*([^;.]+)/i);
      if (m) periodLabel = m[1].trim();
    } catch {
      /* keep default */
    }
  }
  return { stores, periodLabel, skipped };
}
