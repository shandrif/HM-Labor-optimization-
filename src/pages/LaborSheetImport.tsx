import { useEffect, useMemo, useState } from "react";
import { api, cachedApi } from "../api";
import { fmt, fmtSigned } from "../calc";
import { parseLaborSheet, type ParsedSheet } from "../laborSheetParser";
import { Icon, toast } from "../ui";

/** Admin: import the Labor Working Sheet (store data, sales, optimum, actual headcount). */
export default function LaborSheetImport({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [current, setCurrent] = useState<any[]>([]);
  const [label, setLabel] = useState("");
  const [updateOptimum, setUpdateOptimum] = useState(true);
  const [saveActual, setSaveActual] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);

  useEffect(() => {
    cachedApi("/dashboard").then((r) => setCurrent(r.branches)).catch(() => {});
  }, []);

  const onFile = async (f: File | null) => {
    setFile(f);
    setParsed(null);
    setError("");
    if (!f) return;
    try {
      const p = await parseLaborSheet(f);
      setParsed(p);
      setLabel(p.periodLabel);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const diff = useMemo(() => {
    if (!parsed) return null;
    const byCode = new Map(current.map((b) => [b.code, b]));
    const inFile = new Set(parsed.stores.map((s) => s.code));
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    let adsChanged = 0, optChanged = 0, optBefore = 0;
    const added = [];
    for (const s of parsed.stores) {
      const b = byCode.get(s.code);
      if (!b) {
        added.push(s);
        optChanged++; // a new store gets its optimum for the first time
        continue;
      }
      if (Math.abs((b.ads ?? 0) - s.ads) > 0.5) adsChanged++;
      const prev = [b.opt_sm, b.opt_tl, b.opt_ba, b.opt_ca, b.opt_cl];
      optBefore += sum(prev.map((x: number | null) => x ?? 0));
      if (prev.some((x: number | null, i: number) => (x ?? -1) !== s.optimum[i])) optChanged++;
    }
    return {
      added,
      notInFile: current.filter((b) => !inFile.has(b.code)),
      adsChanged,
      optChanged,
      actual: sum(parsed.stores.map((s) => sum(s.actual))),
      optimum: sum(parsed.stores.map((s) => sum(s.optimum))),
      sales: parsed.stores.reduce((t, s) => t + s.ads, 0),
    };
  }, [parsed, current]);

  const apply = async () => {
    if (!parsed || !file) return;
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append(
        "payload",
        JSON.stringify({ stores: parsed.stores, update_optimum: updateOptimum, save_actual: saveActual, period_label: label }),
      );
      const r = await api("/labor-sheet", { method: "POST", body: fd });
      toast(
        `Imported ${r.stores} stores` +
          (r.optimum_changed ? ` · ${r.optimum_changed} optimum changes` : "") +
          (r.upload_id ? " · actual headcount saved" : ""),
      );
      setParsed(null);
      setFile(null);
      onDone();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <div className="cardhead">
        <div>
          <h2>Labor working sheet</h2>
          <div className="sub">Store details, sales (ADS/ATC), optimum headcount and actual headcount from the YR26 workbook</div>
        </div>
        {file && <span className="muted small">{file.name}</span>}
      </div>
      {error && <div className="error">{error}</div>}
      {!parsed && (
        <label
          className={`dropzone ${drag ? "drag" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            onFile(e.dataTransfer.files?.[0] ?? null);
          }}
        >
          <Icon name="file" />
          <b>Drop the Labor Working Sheet here</b>
          <span className="small">the workbook with a “Work_Sheet” tab (.xlsx)</span>
          <input type="file" accept=".xlsx" onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
        </label>
      )}
      {parsed && diff && (
        <div className="panel">
          <div className="stat-row">
            <span>
              <b>{parsed.stores.length}</b> stores
            </span>
            <span>
              <b>{fmt(diff.sales)}</b> sales / day
            </span>
            <span>
              <b>{fmt(diff.actual)}</b> actual HC
            </span>
            <span>
              <b>{fmt(diff.optimum)}</b> optimum HC
            </span>
            <span>
              gap <b>{fmtSigned(diff.actual - diff.optimum)}</b>
            </span>
          </div>
          <ul className="log">
            <li>
              <div className="row">
                <span className="pill plain role">{diff.adsChanged}</span> stores with new sales figures (ADS / ATC)
              </div>
            </li>
            <li>
              <div className="row">
                <span className="pill plain role">{diff.optChanged}</span> stores with a different optimum headcount
              </div>
            </li>
            {diff.added.length > 0 && (
              <li>
                <div className="row">
                  <span className="pill warn">{diff.added.length} new</span>
                  {diff.added.map((s) => `${s.name} (${s.code})`).join(", ")}
                </div>
                {diff.added.some((s) => s.generatedCode) && (
                  <div className="warn-text small">
                    Stores without an ID in the sheet get a temporary code starting with NEW-. Add the real ID in the sheet and import again.
                  </div>
                )}
              </li>
            )}
            {diff.notInFile.length > 0 && (
              <li>
                <div className="row">
                  <span className="pill">{diff.notInFile.length} not in sheet</span>
                  <span className="muted small">{diff.notInFile.map((b) => b.code).join(", ")} — kept as they are</span>
                </div>
              </li>
            )}
            {parsed.skipped > 0 && (
              <li className="muted small">{parsed.skipped} rows without a Region (pipeline / events) were skipped.</li>
            )}
          </ul>
          <div className="formgrid">
            <label className="check">
              <input type="checkbox" checked={updateOptimum} onChange={(e) => setUpdateOptimum(e.target.checked)} />
              Replace optimum headcount with the sheet’s labor model
            </label>
            <label className="check">
              <input type="checkbox" checked={saveActual} onChange={(e) => setSaveActual(e.target.checked)} />
              Save the sheet’s actual headcount as the current headcount
            </label>
          </div>
          {saveActual && (
            <div className="formgrid">
              <label>
                Headcount period
                <input value={label} onChange={(e) => setLabel(e.target.value)} />
              </label>
            </div>
          )}
          <p className="muted small" style={{ margin: "8px 0 12px" }}>
            Store details and sales are always updated. Optimum changes are logged in each store’s history.
          </p>
          <div className="actions">
            <button className="primary" disabled={busy || (saveActual && !label.trim())} onClick={apply}>
              {busy ? "Importing…" : "Import sheet"}
            </button>
            <button className="ghost" onClick={() => onFile(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
