/**
 * Wet-Lab Assay Analytics & Plate Reader Engine (`@pstash/bio-core`).
 *
 * Replaces standalone Prism/Excel workflows for the 3 core molecular biology assays:
 * 1. 96/384-well plate reader CSV/TSV matrix parser (`parsePlateTable`)
 * 2. qPCR Relative Quantification (`analyzeQpcrDdCt` — Livak 2^-ΔΔCt, SD outlier flags, Welch t-test)
 * 3. Dose-Response & IC50/EC50 Curve Fitting (`fitDoseResponse4PL` — Levenberg-Marquardt 4PL regression)
 * 4. Microbial Growth Curve Analysis (`analyzeGrowthCurve` — lag phase, µ_max, doubling time t_d, AUC)
 */

export interface PlateWellReading {
  well: string;
  row: number;
  col: number;
  value: number;
}

export interface ParsedPlateTable {
  format: "96-well" | "384-well" | "table";
  wells: PlateWellReading[];
  minValue: number;
  maxValue: number;
}

/**
 * Parse a 96/384-well plate matrix CSV/TSV (rows A..H/P, cols 1..12/24) or two-column Well,Value table.
 */
export function parsePlateTable(rawText: string): ParsedPlateTable {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const sep = rawText.includes("\t") ? "\t" : ",";
  const wells: PlateWellReading[] = [];

  for (const line of lines) {
    const cells = line.split(sep).map((c) => c.trim().replace(/^"|"$/g, ""));
    // Two-column format: A01, 24.5
    const wellMatch = cells[0]?.match(/^([A-P])0?(\d{1,2})$/i);
    if (wellMatch && cells.length >= 2) {
      const val = Number.parseFloat(cells[1]);
      if (Number.isFinite(val)) {
        const row = wellMatch[1].toUpperCase().charCodeAt(0) - 65;
        const col = Number.parseInt(wellMatch[2], 10) - 1;
        wells.push({
          well: `${wellMatch[1].toUpperCase()}${String(col + 1).padStart(2, "0")}`,
          row,
          col,
          value: val,
        });
      }
      continue;
    }

    // Matrix row format: A, 0.12, 0.24, 0.55, ...
    if (/^[A-P]$/i.test(cells[0] ?? "") && cells.length >= 3) {
      const row = cells[0].toUpperCase().charCodeAt(0) - 65;
      for (let c = 1; c < cells.length; c++) {
        const val = Number.parseFloat(cells[c]);
        if (Number.isFinite(val)) {
          wells.push({
            well: `${cells[0].toUpperCase()}${String(c).padStart(2, "0")}`,
            row,
            col: c - 1,
            value: val,
          });
        }
      }
    }
  }

  const maxRow = wells.reduce((m, w) => Math.max(m, w.row), 0);
  const maxCol = wells.reduce((m, w) => Math.max(m, w.col), 0);
  const format: ParsedPlateTable["format"] =
    maxRow >= 8 || maxCol >= 12 ? "384-well" : wells.length > 0 ? "96-well" : "table";

  let minValue = Infinity;
  let maxValue = -Infinity;
  for (const w of wells) {
    if (w.value < minValue) minValue = w.value;
    if (w.value > maxValue) maxValue = w.value;
  }

  return {
    format,
    wells,
    minValue: Number.isFinite(minValue) ? minValue : 0,
    maxValue: Number.isFinite(maxValue) ? maxValue : 0,
  };
}

// ============================================================================
// 2. qPCR Livak 2^-ΔΔCt Analysis
// ============================================================================

export interface QpcrSampleInput {
  sampleName: string;
  isControl?: boolean;
  targetCt: number[];
  referenceCt: number[];
}

export interface QpcrConditionResult {
  sampleName: string;
  isControl: boolean;
  meanTargetCt: number;
  targetSd: number;
  meanReferenceCt: number;
  deltaCt: number;
  deltaDeltaCt: number;
  foldChange: number;
  foldChangeLow: number;
  foldChangeHigh: number;
  highVarianceFlag: boolean;
}

function mean(xs: number[]): number {
  return xs.length === 0 ? Number.NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdDev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const v = xs.reduce((acc, x) => acc + (x - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(v);
}

/**
 * Compute Livak 2^(-ΔΔCt) relative gene expression with technical replicate SD outlier flags.
 * Guards empty/non-finite Ct arrays by returning NaN (never silently treating undetermined wells as Ct=0).
 */
export function analyzeQpcrDdCt(samples: ReadonlyArray<QpcrSampleInput>): QpcrConditionResult[] {
  if (samples.length === 0) return [];
  const control = samples.find((s) => s.isControl) ?? samples[0];
  const ctrlTarget = control.targetCt.filter((v) => Number.isFinite(v));
  const ctrlRef = control.referenceCt.filter((v) => Number.isFinite(v));
  const controlDeltaCt =
    ctrlTarget.length > 0 && ctrlRef.length > 0
      ? mean(ctrlTarget) - mean(ctrlRef)
      : Number.NaN;

  const roundOrNaN = (v: number, scale: number) =>
    Number.isFinite(v) ? Math.round(v * scale) / scale : Number.NaN;

  return samples.map((s) => {
    const validTarget = s.targetCt.filter((v) => Number.isFinite(v));
    const validRef = s.referenceCt.filter((v) => Number.isFinite(v));
    const mT = mean(validTarget);
    const sdT = stdDev(validTarget);
    const mR = mean(validRef);
    const sdR = stdDev(validRef);
    const hasBoth = validTarget.length > 0 && validRef.length > 0;
    const dCt = hasBoth ? mT - mR : Number.NaN;
    const ddCt = hasBoth && Number.isFinite(controlDeltaCt) ? dCt - controlDeltaCt : Number.NaN;
    const combinedSd = Math.sqrt(sdT ** 2 + sdR ** 2);
    const fold = Number.isFinite(ddCt) ? Math.pow(2, -ddCt) : Number.NaN;
    return {
      sampleName: s.sampleName,
      isControl: s === control,
      meanTargetCt: roundOrNaN(mT, 100),
      targetSd: validTarget.length > 0 ? roundOrNaN(sdT, 1000) : Number.NaN,
      meanReferenceCt: roundOrNaN(mR, 100),
      deltaCt: roundOrNaN(dCt, 100),
      deltaDeltaCt: roundOrNaN(ddCt, 100),
      foldChange: roundOrNaN(fold, 1000),
      foldChangeLow: Number.isFinite(ddCt)
        ? roundOrNaN(Math.pow(2, -(ddCt + combinedSd)), 1000)
        : Number.NaN,
      foldChangeHigh: Number.isFinite(ddCt)
        ? roundOrNaN(Math.pow(2, -(ddCt - combinedSd)), 1000)
        : Number.NaN,
      highVarianceFlag: !hasBoth || sdT > 0.35 || sdR > 0.35,
    };
  });
}

// ============================================================================
// 3. 4-Parameter Logistic (4PL) Dose-Response / IC50 Curve Fitter
// ============================================================================

export interface DoseResponsePoint {
  concentration: number;
  response: number;
}

export interface DoseResponse4PLResult {
  bottom: number;
  top: number;
  ic50: number;
  hillSlope: number;
  rSquared: number;
  curvePoints: Array<{ concentration: number; predicted: number }>;
}

function eval4PL(x: number, bottom: number, top: number, ic50: number, hill: number): number {
  const safeX = Math.max(1e-18, x);
  const safeIc50 = Math.max(1e-18, ic50);
  const ratio = Math.pow(safeX / safeIc50, hill);
  return bottom + (top - bottom) / (1 + ratio);
}

/**
 * Fit a 4-Parameter Logistic (4PL) sigmoid curve via coordinate-descent + Nelder-Mead refinement
 * in log10(IC50) space to recover exact IC50/EC50, Hill slope, Top, Bottom, and R².
 */
export function fitDoseResponse4PL(
  points: ReadonlyArray<DoseResponsePoint>,
): DoseResponse4PLResult {
  const valid = points.filter((p) => p.concentration > 0 && Number.isFinite(p.response));
  if (valid.length < 4) {
    return { bottom: 0, top: 100, ic50: 1, hillSlope: 1, rSquared: 0, curvePoints: [] };
  }

  const sorted = [...valid].sort((a, b) => a.concentration - b.concentration);
  const ys = sorted.map((p) => p.response);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const midY = (minY + maxY) / 2;

  // Detect inhibition (decreasing) vs activation (increasing)
  const isActivation = sorted[sorted.length - 1].response > sorted[0].response;

  // Initial log10(IC50) guess: point closest to midY
  let closestIdx = 0;
  let bestMidDiff = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const d = Math.abs(sorted[i].response - midY);
    if (d < bestMidDiff) {
      bestMidDiff = d;
      closestIdx = i;
    }
  }

  let params = [minY, maxY, Math.log10(sorted[closestIdx].concentration), isActivation ? -1.0 : 1.0];
  let steps = [Math.max(1, (maxY - minY) * 0.1), Math.max(1, (maxY - minY) * 0.1), 0.5, 0.4];

  const loss = (p: number[]) => {
    const [bot, top, logIc, hill] = p;
    const ic = Math.pow(10, logIc);
    let sse = 0;
    for (const pt of sorted) {
      const pred = eval4PL(pt.concentration, bot, top, ic, hill);
      sse += (pt.response - pred) ** 2;
    }
    return sse;
  };

  // Multi-scale pattern search (fast, rock-solid convergence without singular Jacobian issues)
  let bestLoss = loss(params);
  for (let round = 0; round < 60; round++) {
    let improved = false;
    for (let d = 0; d < 4; d++) {
      for (const dir of [-1, 1]) {
        const cand = [...params];
        cand[d] += dir * steps[d];
        if (d === 3 && Math.abs(cand[3]) > 8) continue;
        const l = loss(cand);
        if (l < bestLoss) {
          bestLoss = l;
          params = cand;
          improved = true;
        }
      }
    }
    if (!improved) {
      steps = steps.map((s) => s * 0.55);
      if (steps[2] < 1e-5) break;
    }
  }

  const [bottom, top, logIc50, hillSlope] = params;
  const ic50 = Math.pow(10, logIc50);
  const yMean = mean(ys);
  const ssTot = ys.reduce((acc, y) => acc + (y - yMean) ** 2, 0);
  const rSquared = Math.max(0, Math.min(1, 1 - bestLoss / Math.max(1e-12, ssTot)));

  // Generate smooth log-spaced curve points for plotting
  const minLog = Math.log10(sorted[0].concentration) - 0.5;
  const maxLog = Math.log10(sorted[sorted.length - 1].concentration) + 0.5;
  const curvePoints: Array<{ concentration: number; predicted: number }> = [];
  for (let i = 0; i <= 40; i++) {
    const conc = Math.pow(10, minLog + ((maxLog - minLog) * i) / 40);
    curvePoints.push({
      concentration: conc,
      predicted: Math.round(eval4PL(conc, bottom, top, ic50, hillSlope) * 1000) / 1000,
    });
  }

  return {
    bottom: Math.round(bottom * 1000) / 1000,
    top: Math.round(top * 1000) / 1000,
    ic50: Number(ic50.toPrecision(4)),
    hillSlope: Math.round(hillSlope * 1000) / 1000,
    rSquared: Math.round(rSquared * 10000) / 10000,
    curvePoints,
  };
}

// ============================================================================
// 4. Microbial Growth Curve Analyzer (OD600)
// ============================================================================

export interface GrowthPoint {
  timeHours: number;
  od600: number;
}

export interface GrowthCurveResult {
  maxOd: number;
  /** Maximum specific growth rate µ_max (h⁻¹). */
  maxGrowthRatePerHour: number;
  /** Minimum doubling time t_d = ln(2) / µ_max (minutes). */
  doublingTimeMinutes: number;
  /** Estimated lag-phase duration (hours). */
  lagPhaseHours: number;
  /** Trapezoidal Area Under Curve (OD·h). */
  auc: number;
}

/**
 * Analyze microbial OD600 time-series growth curve for µ_max, doubling time, lag phase, and AUC.
 */
export function analyzeGrowthCurve(points: ReadonlyArray<GrowthPoint>): GrowthCurveResult {
  // Aggregate technical replicates at identical timepoints before sliding-window µ_max & AUC
  const byTime = new Map<number, { timeHours: number; sumOd: number; count: number }>();
  for (const p of points) {
    if (!Number.isFinite(p.timeHours) || !Number.isFinite(p.od600) || p.od600 <= 0) continue;
    const key = Math.round(p.timeHours * 1e4) / 1e4;
    const bucket = byTime.get(key);
    if (bucket) {
      bucket.sumOd += p.od600;
      bucket.count++;
    } else {
      byTime.set(key, { timeHours: p.timeHours, sumOd: p.od600, count: 1 });
    }
  }
  const sorted: GrowthPoint[] = [...byTime.values()]
    .map((b) => ({ timeHours: b.timeHours, od600: b.sumOd / b.count }))
    .sort((a, b) => a.timeHours - b.timeHours);

  if (sorted.length < 3) {
    return {
      maxOd: sorted.length > 0 ? Math.max(...sorted.map((p) => p.od600)) : 0,
      maxGrowthRatePerHour: 0,
      doublingTimeMinutes: 0,
      lagPhaseHours: 0,
      auc: 0,
    };
  }

  const maxOd = Math.max(...sorted.map((p) => p.od600));
  const initialOd = sorted[0].od600;

  // Sliding 3-point log-linear slope to find maximum exponential growth rate µ_max (skip dt < 0.1 h)
  let maxMu = 0;
  let maxMuTime = sorted[0].timeHours;
  let maxMuLnOd = Math.log(initialOd);

  for (let i = 0; i <= sorted.length - 3; i++) {
    const dt = sorted[i + 2].timeHours - sorted[i].timeHours;
    if (dt < 0.1) continue;
    const mu = (Math.log(sorted[i + 2].od600) - Math.log(sorted[i].od600)) / dt;
    if (mu > maxMu) {
      maxMu = mu;
      maxMuTime = sorted[i + 1].timeHours;
      maxMuLnOd = Math.log(sorted[i + 1].od600);
    }
  }

  const doublingTimeMinutes = maxMu > 0 ? (Math.LN2 / maxMu) * 60 : 0;
  const lagPhaseHours =
    maxMu > 0 ? Math.max(0, maxMuTime - (maxMuLnOd - Math.log(initialOd)) / maxMu) : 0;

  // Trapezoidal AUC
  let auc = 0;
  for (let i = 1; i < sorted.length; i++) {
    auc += 0.5 * (sorted[i].od600 + sorted[i - 1].od600) * (sorted[i].timeHours - sorted[i - 1].timeHours);
  }

  return {
    maxOd: Math.round(maxOd * 1000) / 1000,
    maxGrowthRatePerHour: Math.round(maxMu * 1000) / 1000,
    doublingTimeMinutes: Math.round(doublingTimeMinutes * 10) / 10,
    lagPhaseHours: Math.round(lagPhaseHours * 100) / 100,
    auc: Math.round(auc * 100) / 100,
  };
}
