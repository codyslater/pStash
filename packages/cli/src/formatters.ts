/**
 * Rich ANSI terminal formatters, ASCII agarose gel renderer, colored diff/alignment
 * views, and strict `--json` output helpers for the `crackgene` CLI.
 */

import type {
  ConstructDiffResult,
  GelSimulationResult,
  VerificationReport,
} from "@crackgene/bio-core";

function useAnsi(): boolean {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  if (process.env.FORCE_COLOR === "0") return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
}

function wrap(code: string, text: string): string {
  return useAnsi() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export const ansi = {
  bold: (s: string) => wrap("1", s),
  dim: (s: string) => wrap("2", s),
  red: (s: string) => wrap("31", s),
  green: (s: string) => wrap("32", s),
  yellow: (s: string) => wrap("33", s),
  blue: (s: string) => wrap("34", s),
  magenta: (s: string) => wrap("35", s),
  cyan: (s: string) => wrap("36", s),
  gray: (s: string) => wrap("90", s),
  boldGreen: (s: string) => wrap("1;32", s),
  boldRed: (s: string) => wrap("1;31", s),
  boldCyan: (s: string) => wrap("1;36", s),
  boldYellow: (s: string) => wrap("1;33", s),
};

// eslint-disable-next-line no-control-regex
const ANSI_STRIP_RE = /\x1b\[[0-9;]*m/g;

function visibleLength(str: string): number {
  return str.replace(ANSI_STRIP_RE, "").length;
}

function padEndVisible(str: string, width: number): string {
  const diff = width - visibleLength(str);
  return diff > 0 ? str + " ".repeat(diff) : str;
}

function padStartVisible(str: string, width: number): string {
  const diff = width - visibleLength(str);
  return diff > 0 ? " ".repeat(diff) + str : str;
}

/** Write strict machine-readable JSON to stdout with zero extra noise. */
export function printJson(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

export function printError(message: string, jsonMode?: boolean, extra?: Record<string, unknown>): void {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: message, ...extra }, null, 2)}\n`);
  } else {
    process.stderr.write(`${ansi.boldRed("Error:")} ${message}\n`);
  }
}

export interface TableColumn {
  header: string;
  align?: "left" | "right";
}

/** Render a crisp, ANSI-safe aligned terminal table. */
export function renderTable(columns: TableColumn[], rows: string[][]): string {
  const widths = columns.map((col, idx) => {
    let max = visibleLength(col.header);
    for (const row of rows) {
      const cell = row[idx] ?? "";
      const len = visibleLength(cell);
      if (len > max) max = len;
    }
    return max;
  });

  const headerLine = columns
    .map((col, i) => {
      const padded =
        col.align === "right"
          ? padStartVisible(col.header, widths[i])
          : padEndVisible(col.header, widths[i]);
      return ansi.bold(padded);
    })
    .join("  ");

  const separator = widths.map((w) => ansi.dim("─".repeat(w))).join("  ");

  const bodyLines = rows.map((row) =>
    columns
      .map((col, i) => {
        const cell = row[i] ?? "";
        return col.align === "right"
          ? padStartVisible(cell, widths[i])
          : padEndVisible(cell, widths[i]);
      })
      .join("  "),
  );

  return [headerLine, separator, ...bodyLines].join("\n");
}

export function formatBp(bp: number): string {
  if (bp >= 1000) {
    const kb = bp / 1000;
    return `${kb >= 10 ? kb.toFixed(1) : kb.toFixed(2)} kb`;
  }
  return `${Math.round(bp)} bp`;
}

/**
 * Render a multi-lane ASCII virtual agarose gel with ladder size markers and
 * relative Ferguson-plot migration rows.
 */
export function renderAsciiGel(gel: GelSimulationResult, rowsCount = 22): string {
  const lanes = gel.lanes;
  if (lanes.length === 0) return "(empty gel)";

  const colWidth = 12;
  const ladderLane = lanes.find((l) => l.kind === "ladder");
  const lines: string[] = [];

  lines.push(
    ansi.boldCyan(
      `Virtual Agarose Gel (${gel.agarosePercent.toFixed(1)}% agarose · ${gel.voltageV}V · ${gel.runTimeMin} min · ${gel.ladderId})`,
    ),
  );

  const labelRow =
    " ".repeat(10) +
    lanes
      .map((lane, idx) => {
        const shortLabel = lane.label.length > colWidth - 1 ? lane.label.slice(0, colWidth - 2) + "…" : lane.label;
        return padEndVisible(ansi.bold(`L${idx + 1}:${shortLabel}`), colWidth);
      })
      .join(" ");
  lines.push(labelRow);

  const wellRow =
    "   Wells  " + lanes.map(() => padEndVisible(ansi.dim("┌────────┐"), colWidth)).join(" ");
  lines.push(wellRow);

  const borderTop =
    "          " + "┌" + "─".repeat(lanes.length * (colWidth + 1) + 1) + "┐";
  lines.push(ansi.dim(borderTop));

  // Pre-bin bands per lane into rows [0 .. rowsCount - 1]
  const laneRows: Array<Map<number, { maxIntensity: number; isRef: boolean; sizeLabel: string }>> =
    lanes.map((lane) => {
      const map = new Map<number, { maxIntensity: number; isRef: boolean; sizeLabel: string }>();
      for (const band of lane.bands) {
        const r = Math.max(0, Math.min(rowsCount - 1, Math.round(band.relativeMigration * (rowsCount - 1))));
        const prev = map.get(r);
        if (!prev || band.intensity > prev.maxIntensity) {
          map.set(r, {
            maxIntensity: band.intensity,
            isRef: Boolean(band.isReferenceBand),
            sizeLabel: band.label ?? formatBp(band.sizeBp),
          });
        }
      }
      return map;
    });

  // Find row labels from ladder lane
  const ladderRowLabels = new Map<number, string>();
  if (ladderLane) {
    for (const band of ladderLane.bands) {
      const r = Math.max(0, Math.min(rowsCount - 1, Math.round(band.relativeMigration * (rowsCount - 1))));
      if (!ladderRowLabels.has(r) || band.isReferenceBand) {
        ladderRowLabels.set(r, band.label ?? formatBp(band.sizeBp));
      }
    }
  }

  for (let r = 0; r < rowsCount; r++) {
    const marker = ladderRowLabels.get(r) ?? "";
    const prefix = padStartVisible(ansi.dim(marker), 9) + " ";
    const cells = lanes.map((lane, laneIdx) => {
      const hit = laneRows[laneIdx].get(r);
      if (!hit) {
        return padEndVisible(ansi.gray("    ·    "), colWidth);
      }
      const glyph = hit.isRef || hit.maxIntensity >= 0.75 ? "━━━━━━━━" : hit.maxIntensity >= 0.4 ? "────────" : "╌╌╌╌╌╌╌╌";
      const styled =
        lane.kind === "ladder"
          ? hit.isRef
            ? ansi.boldYellow(glyph)
            : ansi.yellow(glyph)
          : ansi.boldCyan(glyph);
      return padEndVisible(` ${styled} `, colWidth);
    });
    lines.push(`${prefix}${ansi.dim("│")} ${cells.join(" ")}${ansi.dim("│")}`);
  }

  const borderBottom =
    "          " + "└" + "─".repeat(lanes.length * (colWidth + 1) + 1) + "┘";
  lines.push(ansi.dim(borderBottom));

  // Band size legend per non-ladder lane
  for (let i = 0; i < lanes.length; i++) {
    const lane = lanes[i];
    if (lane.kind === "ladder") continue;
    const sizes = lane.bands.map((b) =>
      b.conformation === "linear"
        ? formatBp(b.sizeBp)
        : `${formatBp(b.sizeBp)} (${b.conformation})`,
    );
    lines.push(`  ${ansi.bold(`L${i + 1} ${lane.label}`)}: ${sizes.join(", ")}`);
  }

  return lines.join("\n");
}

/** Render a human-readable colored semantic construct diff. */
export function renderConstructDiff(diff: ConstructDiffResult): string {
  const lines: string[] = [];
  lines.push(
    ansi.bold(
      `Diff: ${diff.constructA.name} (${diff.constructA.length} bp, ${diff.constructA.topology})  ↔  ${diff.constructB.name} (${diff.constructB.length} bp, ${diff.constructB.topology})`,
    ),
  );
  lines.push(
    `Identity: ${diff.identicalSequence ? ansi.boldGreen("100.00% (identical)") : ansi.boldYellow(`${diff.identityPercent.toFixed(2)}%`)}  |  Length delta: ${diff.lengthDelta >= 0 ? `+${diff.lengthDelta}` : diff.lengthDelta} bp  |  Circular offset: ${diff.circularOffset} bp`,
  );

  if (diff.sequenceDiffs.length > 0) {
    lines.push("");
    lines.push(ansi.bold(`Sequence differences (${diff.sequenceDiffs.length}):`));
    const rows = diff.sequenceDiffs.slice(0, 50).map((d) => [
      `${d.posA + 1}`,
      `${d.posB + 1}`,
      d.type,
      ansi.red(d.seqA || "—"),
      ansi.green(d.seqB || "—"),
    ]);
    lines.push(
      renderTable(
        [
          { header: "Pos A", align: "right" },
          { header: "Pos B", align: "right" },
          { header: "Type" },
          { header: "Ref (A)" },
          { header: "Alt (B)" },
        ],
        rows,
      ),
    );
    if (diff.sequenceDiffs.length > 50) {
      lines.push(ansi.dim(`  ... and ${diff.sequenceDiffs.length - 50} more hunks`));
    }
  }

  if (diff.aminoAcidDiffs.length > 0) {
    lines.push("");
    lines.push(ansi.bold(`Amino acid changes (${diff.aminoAcidDiffs.length}):`));
    const rows = diff.aminoAcidDiffs.map((a) => [
      a.featureName,
      `${a.residueNumber}`,
      a.kind === "silent" ? ansi.dim(a.notation) : ansi.boldRed(a.notation),
      a.kind,
    ]);
    lines.push(
      renderTable(
        [
          { header: "CDS" },
          { header: "Residue", align: "right" },
          { header: "Change" },
          { header: "Impact" },
        ],
        rows,
      ),
    );
  }

  if (diff.featureDiffs.length > 0) {
    lines.push("");
    lines.push(ansi.bold(`Feature differences (${diff.featureDiffs.length}):`));
    for (const f of diff.featureDiffs) {
      const badge =
        f.status === "added"
          ? ansi.green("+")
          : f.status === "removed"
            ? ansi.red("-")
            : ansi.yellow("~");
      lines.push(`  ${badge} ${f.featureName}${f.details ? ansi.dim(` (${f.details})`) : ""}`);
    }
  }

  lines.push("");
  lines.push(ansi.dim(diff.summary));
  return lines.join("\n");
}

/** Render a colored verification report summary for Sanger / Nanopore runs. */
export function renderVerificationReport(report: VerificationReport): string {
  const lines: string[] = [];
  const badge = report.passed
    ? ansi.boldGreen("PASS · VERIFIED")
    : report.status === "insufficient_coverage"
      ? ansi.boldYellow("FAIL · INSUFFICIENT COVERAGE")
      : ansi.boldRed("FAIL · MUTATIONS DETECTED");

  lines.push(`${badge}  ${ansi.bold(report.constructName)} (${report.constructLength.toLocaleString()} bp)`);
  lines.push(
    `Coverage: ${report.coveragePercent.toFixed(1)}%  |  Reads aligned: ${report.alignments.length}  |  Variants: ${report.variants.length}`,
  );
  lines.push(
    `Impacts: missense=${report.impactSummary.missense}, nonsense=${report.impactSummary.nonsense}, frameshift=${report.impactSummary.frameshift}, in-frame=${report.impactSummary.inFrameIndel}, silent=${report.impactSummary.silent}, non-coding=${report.impactSummary.nonCoding}`,
  );

  if (report.variants.length > 0) {
    lines.push("");
    const rows = report.variants.slice(0, 50).map((v) => [
      `${v.refPos + 1}`,
      v.type,
      `${ansi.red(v.refBase || "—")} → ${ansi.green(v.readBase || "—")}`,
      v.featureName ?? "—",
      v.aaChange ?? "—",
      v.impact === "silent" || v.impact === "non_coding"
        ? ansi.yellow(v.impact)
        : ansi.boldRed(v.impact),
    ]);
    lines.push(
      renderTable(
        [
          { header: "Pos", align: "right" },
          { header: "Type" },
          { header: "Change" },
          { header: "Feature" },
          { header: "AA" },
          { header: "Impact" },
        ],
        rows,
      ),
    );
  }

  lines.push("");
  lines.push(ansi.dim(report.summary));
  return lines.join("\n");
}
