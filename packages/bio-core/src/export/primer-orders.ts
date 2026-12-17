/**
 * Oligonucleotide / primer ordering export utilities for IDT, Twist Bioscience,
 * and GenScript, including 96-well plate coordinate assignment (A1..H12).
 */

import type { PrimerOrderEntry } from "../types/cloning";

export type PrimerOrderFormat =
  | "idt_bulk_tsv"
  | "idt_bulk_csv"
  | "idt_plate"
  | "twist_csv"
  | "genscript_csv";

export interface PrimerOrderExportOptions {
  /** Include header row (default: true). */
  includeHeader?: boolean;
  /** Default plate name/number prefix for plate layouts (default: "Plate1"). */
  plateNamePrefix?: string;
  /** Zero-pad well column (e.g. "A01" vs "A1", default: false -> "A1..H12"). */
  zeroPadWell?: boolean;
  /** Fill wells by row ("A1, A2, ..., A12, B1") or by column ("A1, B1, ..., H1, A2") (default: "row"). */
  plateFillOrder?: "row" | "column";
}

const WELL_ROWS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

function neutralizeSpreadsheetFormula(str: string): string {
  return FORMULA_TRIGGER_RE.test(str) ? `'${str}` : str;
}

function escapeCsvCell(value: string | number | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  const safe = neutralizeSpreadsheetFormula(value);
  if (safe.includes(",") || safe.includes('"') || safe.includes("\n") || safe.includes("\r")) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeTsvCell(value: string | number | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  const safe = neutralizeSpreadsheetFormula(value);
  return safe.replace(/[\t\r\n]+/g, " ");
}

function formatCsvFixedNumber(value: number | undefined, decimals = 1): string {
  if (value === undefined || !Number.isFinite(value)) return "";
  return value.toFixed(decimals);
}

/**
 * Compute the 96-well coordinate for a 0-based index (e.g. 0 -> { plateNumber: 1, wellPosition: "A1" }).
 */
export function indexToWellCoordinate(
  index: number,
  options: { zeroPadWell?: boolean; plateFillOrder?: "row" | "column" } = {},
): { plateNumber: number; wellPosition: string } {
  const safeIndex = Math.max(0, Math.floor(index));
  const plateNumber = Math.floor(safeIndex / 96) + 1;
  const withinPlate = safeIndex % 96;

  let rowIdx: number;
  let colNum: number;
  if (options.plateFillOrder === "column") {
    colNum = Math.floor(withinPlate / 8) + 1;
    rowIdx = withinPlate % 8;
  } else {
    rowIdx = Math.floor(withinPlate / 12);
    colNum = (withinPlate % 12) + 1;
  }

  const colStr = options.zeroPadWell ? String(colNum).padStart(2, "0") : String(colNum);
  return {
    plateNumber,
    wellPosition: `${WELL_ROWS[rowIdx]}${colStr}`,
  };
}

/**
 * Assign 96-well plate coordinates (`A1..H12`, incrementing `plateNumber` every 96 oligos)
 * to any primer entries that do not already carry well positions (or unconditionally when `overwrite` is true).
 */
export function assignWellCoordinates(
  entries: readonly PrimerOrderEntry[],
  options: {
    zeroPadWell?: boolean;
    plateFillOrder?: "row" | "column";
    overwrite?: boolean;
  } = {},
): PrimerOrderEntry[] {
  return entries.map((entry, idx) => {
    if (!options.overwrite && entry.wellPosition && entry.plateNumber) {
      return { ...entry };
    }
    const coord = indexToWellCoordinate(idx, options);
    return {
      ...entry,
      wellPosition: options.overwrite ? coord.wellPosition : (entry.wellPosition ?? coord.wellPosition),
      plateNumber: options.overwrite ? coord.plateNumber : (entry.plateNumber ?? coord.plateNumber),
    };
  });
}

function mapIdtPurification(p: PrimerOrderEntry["purification"]): string {
  if (p === "STD") return "STD";
  if (p === "PAGE") return "PAGE";
  return "HPLC";
}

function mapGenScriptPurification(p: PrimerOrderEntry["purification"]): string {
  if (p === "STD") return "Desalted";
  if (p === "PAGE") return "PAGE";
  return "HPLC";
}

function mapScaleForVendor(
  scale: PrimerOrderEntry["scale"],
  vendor: "idt" | "twist" | "genscript",
): string {
  if (vendor === "idt") return scale;
  if (vendor === "twist") {
    switch (scale) {
      case "25nm":
        return "25 nmol";
      case "100nm":
        return "100 nmol";
      case "250nm":
        return "250 nmol";
      case "1um":
        return "1 umol";
    }
  }
  switch (scale) {
    case "25nm":
      return "25 nmol";
    case "100nm":
      return "100 nmol";
    case "250nm":
      return "250 nmol";
    case "1um":
      return "1 umol";
  }
}

/**
 * Export primer order entries to commercial vendor bulk-upload formats:
 * - `"idt_bulk_tsv"`: IDT Bulk Input TSV (`Name\tSequence\tScale\tPurification`)
 * - `"idt_bulk_csv"`: IDT Bulk Input CSV (`Name,Sequence,Scale,Purification`)
 * - `"idt_plate"`: IDT 96-Well Plate CSV (`Plate,Well Position,Name,Sequence,Scale,Purification`)
 * - `"twist_csv"`: Twist Bioscience CSV (`Name,Sequence,Length,Scale,Purification,Notes`)
 * - `"genscript_csv"`: GenScript CSV (`Primer Name,Sequence (5'-3'),Length,Scale,Purification,Tm (C),GC%`)
 */
export function exportPrimerOrder(
  entries: readonly PrimerOrderEntry[],
  format: PrimerOrderFormat,
  options: PrimerOrderExportOptions = {},
): string {
  const includeHeader = options.includeHeader ?? true;
  const platePrefix = options.plateNamePrefix ?? "Plate";
  const lines: string[] = [];

  if (format === "idt_bulk_tsv") {
    if (includeHeader) {
      lines.push(["Name", "Sequence", "Scale", "Purification"].join("\t"));
    }
    for (const e of entries) {
      lines.push(
        [
          escapeTsvCell(e.name),
          escapeTsvCell(e.sequence.toUpperCase()),
          escapeTsvCell(mapScaleForVendor(e.scale, "idt")),
          escapeTsvCell(mapIdtPurification(e.purification)),
        ].join("\t"),
      );
    }
    return lines.join("\n");
  }

  if (format === "idt_bulk_csv") {
    if (includeHeader) {
      lines.push("Name,Sequence,Scale,Purification");
    }
    for (const e of entries) {
      lines.push(
        [
          escapeCsvCell(e.name),
          escapeCsvCell(e.sequence.toUpperCase()),
          escapeCsvCell(mapScaleForVendor(e.scale, "idt")),
          escapeCsvCell(mapIdtPurification(e.purification)),
        ].join(","),
      );
    }
    return lines.join("\n");
  }

  if (format === "idt_plate") {
    const plated = assignWellCoordinates(entries, {
      zeroPadWell: options.zeroPadWell ?? false,
      plateFillOrder: options.plateFillOrder ?? "row",
    });
    if (includeHeader) {
      lines.push("Plate,Well Position,Name,Sequence,Scale,Purification");
    }
    for (const e of plated) {
      const plateLabel = `${platePrefix}${e.plateNumber ?? 1}`;
      lines.push(
        [
          escapeCsvCell(plateLabel),
          escapeCsvCell(e.wellPosition ?? "A1"),
          escapeCsvCell(e.name),
          escapeCsvCell(e.sequence.toUpperCase()),
          escapeCsvCell(mapScaleForVendor(e.scale, "idt")),
          escapeCsvCell(mapIdtPurification(e.purification)),
        ].join(","),
      );
    }
    return lines.join("\n");
  }

  if (format === "twist_csv") {
    if (includeHeader) {
      lines.push("Name,Sequence,Length,Scale,Purification,Notes");
    }
    for (const e of entries) {
      lines.push(
        [
          escapeCsvCell(e.name),
          escapeCsvCell(e.sequence.toUpperCase()),
          escapeCsvCell(e.length || e.sequence.length),
          escapeCsvCell(mapScaleForVendor(e.scale, "twist")),
          escapeCsvCell(e.purification),
          escapeCsvCell(e.notes ?? ""),
        ].join(","),
      );
    }
    return lines.join("\n");
  }

  // genscript_csv
  if (includeHeader) {
    lines.push("Primer Name,Sequence (5'-3'),Length,Scale,Purification,Tm (C),GC%");
  }
  for (const e of entries) {
    lines.push(
      [
        escapeCsvCell(e.name),
        escapeCsvCell(e.sequence.toUpperCase()),
        escapeCsvCell(e.length || e.sequence.length),
        escapeCsvCell(mapScaleForVendor(e.scale, "genscript")),
        escapeCsvCell(mapGenScriptPurification(e.purification)),
        formatCsvFixedNumber(e.tm, 1),
        formatCsvFixedNumber(e.gcPercent, 1),
      ].join(","),
    );
  }
  return lines.join("\n");
}
