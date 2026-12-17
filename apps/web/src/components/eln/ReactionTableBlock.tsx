/**
 * ReactionTableBlock — Interactive linked dsDNA reaction stoichiometry calculator
 * embedded inside Split Notebook Markdown notes (`![[reaction:...]]`).
 *
 * - Links rows to Constructs (`pET28a-eGFP`) or LIMS Registry entities (`[[@PLM-0001]]`, `[[@OLG-0001]]`)
 * - Computes exact dsDNA mass (ng from fmol & bp via 660 g/mol/bp), pipetting volume (µL),
 *   Master Mix, and Nuclease-free H2O fill to `totalVolumeUl`
 * - Surfaces LIMS Freezer / Box / Well location badges & stock concentration
 * - Supports Add Row, Delete Row, Copy Pipetting Sheet, and Save back into Markdown
 */

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  Check,
  Copy,
  MapPin,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import type { Construct } from "@pstash/bio-core";
import type { LimsDatabase } from "@pstash/lims-core";
import {
  LIMS_STORAGE_KEY,
  LIMS_UPDATED_EVENT,
  loadOrCreateLimsDb,
} from "../lims/LimsWorkspaceModal";
import { getRailTheme } from "../vault/themeClasses";
import {
  calculateReactionStoichiometry,
  cleanReferenceName,
  findConstructForRef,
  lookupLimsReagentLocation,
  serializeReactionEmbed,
  type ReactionRowSpec,
  type ReactionSpec,
} from "./eln-utils";

export interface ReactionTableBlockProps {
  spec: ReactionSpec;
  rawToken: string;
  constructs: Construct[];
  theme: "dark" | "light";
  onSaveReaction?: (rawToken: string, updatedToken: string, updatedSpec: ReactionSpec) => void;
  onSelectConstruct?: (constructId: string) => void;
  onOpenRegistryEntity?: (entityId: string) => void;
  onCopyText?: (text: string, label?: string) => void;
}

function formatMwLabel(mwGPerMol: number): string {
  if (mwGPerMol <= 0) return "—";
  if (mwGPerMol >= 1_000_000) return `${(mwGPerMol / 1_000_000).toFixed(2)} MDa`;
  return `${(mwGPerMol / 1_000).toFixed(1)} kDa`;
}

export const ReactionTableBlock: React.FC<ReactionTableBlockProps> = ({
  spec,
  rawToken,
  constructs,
  theme,
  onSaveReaction,
  onSelectConstruct,
  onOpenRegistryEntity,
  onCopyText,
}) => {
  const t = getRailTheme(theme);
  const [draft, setDraft] = useState<ReactionSpec>(() => spec);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [limsRevision, setLimsRevision] = useState(0);

  // Sync draft when external Markdown prop changes
  useEffect(() => {
    setDraft(spec);
  }, [rawToken, spec]);

  // Listen to LIMS updates
  useEffect(() => {
    if (typeof window === "undefined") return;
    const bump = () => setLimsRevision((r) => r + 1);
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === LIMS_STORAGE_KEY) bump();
    };
    window.addEventListener(LIMS_UPDATED_EVENT, bump);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(LIMS_UPDATED_EVENT, bump);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const limsDb = useMemo<LimsDatabase | null>(() => {
    try {
      return loadOrCreateLimsDb(constructs);
    } catch {
      return null;
    }
  }, [constructs, limsRevision]);

  const limsEntities = useMemo(
    () => (limsDb ? limsDb.listEntities().filter((e) => e.status !== "archived") : []),
    [limsDb],
  );

  // Auto-resolve length for any row linked to a construct/LIMS entity whose length is 0
  const resolvedSpec = useMemo<ReactionSpec>(() => {
    return {
      ...draft,
      rows: draft.rows.map((row) => {
        if (row.lengthBp > 0) return row;
        const matchedC = findConstructForRef(constructs, row.ref || row.label);
        if (matchedC) {
          return { ...row, lengthBp: matchedC.sequence.length };
        }
        const lookup = lookupLimsReagentLocation(
          row.ref || row.label,
          constructs,
          limsDb,
        );
        if (lookup?.lengthBp) {
          return { ...row, lengthBp: lookup.lengthBp };
        }
        return row;
      }),
    };
  }, [draft, constructs, limsDb]);

  const calc = useMemo(
    () => calculateReactionStoichiometry(resolvedSpec),
    [resolvedSpec],
  );

  const isDirty = useMemo(
    () => serializeReactionEmbed(resolvedSpec) !== serializeReactionEmbed(spec),
    [resolvedSpec, spec],
  );

  const updateRow = (idx: number, patch: Partial<ReactionRowSpec>) => {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    }));
  };

  const handleRefSelect = (idx: number, rawRef: string) => {
    if (!rawRef) {
      updateRow(idx, { ref: undefined });
      return;
    }
    const clean = cleanReferenceName(rawRef);
    const matchedConstruct = findConstructForRef(constructs, clean);
    const lookup = lookupLimsReagentLocation(clean, constructs, limsDb);
    const nextLength =
      matchedConstruct?.sequence.length || lookup?.lengthBp || draft.rows[idx]?.lengthBp || 0;
    const nextConc =
      lookup?.stockConcNgUl && lookup.stockConcNgUl > 0
        ? lookup.stockConcNgUl
        : (draft.rows[idx]?.stockConcNgUl ?? 50);

    updateRow(idx, {
      ref: `[[@${clean}]]`,
      label: lookup ? `${lookup.entity.name}` : matchedConstruct ? matchedConstruct.name : clean,
      lengthBp: nextLength,
      stockConcNgUl: nextConc,
      moleculeType:
        lookup?.entity.moleculeType === "ssDNA" || matchedConstruct?.moleculeType === "ssDNA"
          ? "ssDNA"
          : "dsDNA",
    });
  };

  const handleAddRow = () => {
    const defaultConstruct = constructs[0];
    setDraft((prev) => ({
      ...prev,
      rows: [
        ...prev.rows,
        {
          id: `rxn-row-${Date.now().toString(36)}`,
          label: defaultConstruct ? defaultConstruct.name : `Fragment ${prev.rows.length + 1}`,
          ref: defaultConstruct ? `[[@${defaultConstruct.name}]]` : undefined,
          lengthBp: defaultConstruct?.sequence.length ?? 1000,
          targetFmol: 50,
          stockConcNgUl: 50,
        },
      ],
    }));
  };

  const handleDeleteRow = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.filter((_, i) => i !== idx),
    }));
  };

  const handleSave = () => {
    if (!onSaveReaction) return;
    const serialized = serializeReactionEmbed(resolvedSpec);
    onSaveReaction(rawToken, serialized, resolvedSpec);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1600);
  };

  const handleCopyPipettingSheet = () => {
    const lines = [
      `# ${resolvedSpec.title} (Total: ${calc.totalVolumeUl} µL)`,
      "Component\tLink\tLength (bp)\tTarget (fmol)\tMass (ng)\tStock (ng/µL)\tVolume (µL)\tFreezer Location",
    ];
    for (const item of calc.rows) {
      const lookup = lookupLimsReagentLocation(
        item.row.ref || item.row.label,
        constructs,
        limsDb,
      );
      lines.push(
        [
          item.row.label,
          cleanReferenceName(item.row.ref || ""),
          item.row.lengthBp,
          item.row.targetFmol,
          item.massNg.toFixed(1),
          item.row.stockConcNgUl,
          item.volumeUl.toFixed(2),
          lookup ? `${lookup.locationPath} / ${lookup.badgeText}` : "—",
        ].join("\t"),
      );
    }
    if (calc.masterMixVolumeUl > 0) {
      lines.push(
        [
          resolvedSpec.masterMixLabel || "Master Mix",
          "",
          "",
          "",
          "",
          "",
          calc.masterMixVolumeUl.toFixed(2),
          "",
        ].join("\t"),
      );
    }
    lines.push(
      [
        "Nuclease-free H2O",
        "",
        "",
        "",
        "",
        "",
        calc.waterFillUl.toFixed(2),
        "Fill to total volume",
      ].join("\t"),
    );

    const text = lines.join("\n");
    if (onCopyText) {
      onCopyText(text, `${resolvedSpec.title} Pipetting Sheet`);
    } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
    }
    setCopiedNotice(true);
    setTimeout(() => setCopiedNotice(false), 1600);
  };

  return (
    <div
      data-bio-embed="reaction"
      className={`my-3 overflow-hidden rounded-xl border ${
        t.isDark
          ? "border-indigo-400/25 bg-[#12151E]/95"
          : "border-indigo-200 bg-white shadow-2xs"
      }`}
    >
      {/* Header */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 ${
          t.isDark
            ? "border-white/10 bg-[#0E1118]/90"
            : "border-slate-200 bg-indigo-50/50"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Calculator
            className={`h-3.5 w-3.5 shrink-0 ${
              t.isDark ? "text-indigo-300" : "text-indigo-700"
            }`}
          />
          <input
            type="text"
            value={draft.title}
            onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
            aria-label="Reaction title"
            className={`min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none ${t.textPrimary}`}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <label className={`flex items-center gap-1 text-[11px] ${t.textMuted}`}>
            <span>Total</span>
            <input
              type="number"
              min={1}
              step={1}
              aria-label="Total reaction volume (µL)"
              value={draft.totalVolumeUl}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  setDraft((p) => ({ ...p, totalVolumeUl: Math.max(1, v) }));
                }
              }}
              className={`w-14 rounded border px-1.5 py-0.5 text-right font-mono text-[11px] tabular-nums ${t.inputBg}`}
            />
            <span>µL</span>
          </label>

          <button
            type="button"
            onClick={handleAddRow}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
          >
            <Plus className="h-3 w-3" />
            Add Row
          </button>

          <button
            type="button"
            onClick={handleCopyPipettingSheet}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
            title="Copy TSV pipetting sheet with LIMS freezer box/well locations"
          >
            {copiedNotice ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copiedNotice ? "Copied" : "Copy Pipetting Sheet"}
          </button>

          {onSaveReaction && (
            <button
              type="button"
              onClick={handleSave}
              disabled={!isDirty && !savedNotice}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer disabled:opacity-45 ${
                isDirty ? t.buttonPrimary : t.buttonSecondary
              }`}
            >
              {savedNotice ? (
                <Check className="h-3 w-3" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              {savedNotice ? "Saved" : "Save to Note"}
            </button>
          )}
        </div>
      </div>

      {/* Stoichiometry Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]">
          <thead>
            <tr
              className={`border-b text-[10px] uppercase tracking-wider ${
                t.isDark
                  ? "border-white/10 bg-white/[0.03] text-slate-400"
                  : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              <th className="px-2.5 py-1.5">Component / Link</th>
              <th className="px-2 py-1.5 text-right">Length (bp)</th>
              <th className="px-2 py-1.5 text-right">MW</th>
              <th className="px-2 py-1.5 text-right">Target (fmol)</th>
              <th className="px-2 py-1.5 text-right">Mass (ng)</th>
              <th className="px-2 py-1.5 text-right">Stock (ng/µL)</th>
              <th className="px-2 py-1.5 text-right">Pipette (µL)</th>
              <th className="px-2.5 py-1.5">Freezer / Well</th>
              <th className="px-1.5 py-1.5">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody className={`divide-y ${t.divider}`}>
            {calc.rows.map((item, idx) => {
              const lookup = lookupLimsReagentLocation(
                item.row.ref || item.row.label,
                constructs,
                limsDb,
              );
              const matchedC = findConstructForRef(
                constructs,
                item.row.ref || item.row.label,
              );
              const currentRefVal = cleanReferenceName(item.row.ref || "");

              return (
                <tr key={item.row.id || idx}>
                  <td className="px-2.5 py-1.5 min-w-[180px]">
                    <div className="space-y-1">
                      <input
                        type="text"
                        value={item.row.label}
                        onChange={(e) => updateRow(idx, { label: e.target.value })}
                        aria-label={`Component ${idx + 1} label`}
                        className={`w-full rounded border px-1.5 py-0.5 text-[11px] font-medium ${t.inputBg}`}
                      />
                      <div className="flex items-center gap-1">
                        <select
                          aria-label={`Link construct or LIMS ID for row ${idx + 1}`}
                          value={currentRefVal}
                          onChange={(e) => handleRefSelect(idx, e.target.value)}
                          className={`w-full rounded border px-1 py-0.5 font-mono text-[10px] ${t.inputBg}`}
                        >
                          <option value="">Link construct / LIMS ID...</option>
                          {constructs.map((c) => (
                            <option key={`c-${c.id}`} value={c.name}>
                              {c.name} ({c.sequence.length} bp)
                            </option>
                          ))}
                          {limsEntities.map((ent) => (
                            <option key={`l-${ent.id}`} value={ent.registryId}>
                              {ent.registryId} · {ent.name}
                            </option>
                          ))}
                        </select>
                        {matchedC && onSelectConstruct && (
                          <button
                            type="button"
                            onClick={() => onSelectConstruct(matchedC.id)}
                            className={`shrink-0 rounded px-1 py-0.5 text-[10px] cursor-pointer ${t.buttonGhost}`}
                            title={`Focus ${matchedC.name}`}
                          >
                            Focus
                          </button>
                        )}
                      </div>
                    </div>
                  </td>

                  <td className="px-2 py-1.5 text-right">
                    <input
                      type="number"
                      min={0}
                      aria-label={`Row ${idx + 1} length bp`}
                      value={item.row.lengthBp}
                      onChange={(e) =>
                        updateRow(idx, {
                          lengthBp: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className={`w-20 rounded border px-1.5 py-0.5 text-right font-mono tabular-nums ${t.inputBg}`}
                    />
                  </td>

                  <td
                    className={`px-2 py-1.5 text-right font-mono tabular-nums whitespace-nowrap ${t.textMuted}`}
                    title={`${item.mwGPerMol.toLocaleString()} g/mol`}
                  >
                    {formatMwLabel(item.mwGPerMol)}
                  </td>

                  <td className="px-2 py-1.5 text-right">
                    <input
                      type="number"
                      min={0}
                      step={5}
                      aria-label={`Row ${idx + 1} target fmol`}
                      value={item.row.targetFmol}
                      onChange={(e) =>
                        updateRow(idx, {
                          targetFmol: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className={`w-16 rounded border px-1.5 py-0.5 text-right font-mono tabular-nums ${t.inputBg}`}
                    />
                  </td>

                  <td className="px-2 py-1.5 text-right font-mono tabular-nums font-medium whitespace-nowrap">
                    {item.massNg.toFixed(1)} ng
                  </td>

                  <td className="px-2 py-1.5 text-right">
                    <input
                      type="number"
                      min={0}
                      step={1}
                      aria-label={`Row ${idx + 1} stock concentration ng/µL`}
                      value={item.row.stockConcNgUl}
                      onChange={(e) =>
                        updateRow(idx, {
                          stockConcNgUl: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className={`w-16 rounded border px-1.5 py-0.5 text-right font-mono tabular-nums ${t.inputBg}`}
                    />
                  </td>

                  <td className="px-2 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                    <span
                      className={`font-bold ${
                        item.lowVolumeWarning
                          ? t.isDark
                            ? "text-amber-300"
                            : "text-amber-700"
                          : t.isDark
                            ? "text-cyan-300"
                            : "text-indigo-700"
                      }`}
                      title={
                        item.lowVolumeWarning
                          ? "Pipetting volume < 0.5 µL — dilute working stock 1:10 for accuracy"
                          : undefined
                      }
                    >
                      {item.volumeUl.toFixed(2)} µL
                    </span>
                  </td>

                  <td className="px-2.5 py-1.5 whitespace-nowrap">
                    {lookup ? (
                      <button
                        type="button"
                        onClick={() => onOpenRegistryEntity?.(lookup.entity.id)}
                        title={
                          lookup.locationPath
                            ? `${lookup.entity.registryId} · ${lookup.locationPath} / ${lookup.badgeText}`
                            : `${lookup.entity.registryId} · ${lookup.badgeText}`
                        }
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                          t.isDark
                            ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                            : "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                        }`}
                      >
                        <MapPin className="h-2.5 w-2.5 shrink-0" />
                        <span className="font-mono font-semibold">
                          {lookup.entity.registryId}
                        </span>
                        <span>{lookup.badgeText}</span>
                      </button>
                    ) : (
                      <span className={`text-[10.5px] ${t.textMuted}`}>Unlinked</span>
                    )}
                  </td>

                  <td className="px-1.5 py-1.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleDeleteRow(idx)}
                      aria-label={`Remove row ${idx + 1}`}
                      className={`rounded p-1 cursor-pointer ${t.buttonGhost}`}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              );
            })}

            {/* Master Mix / Enzyme Buffer Row */}
            <tr
              className={
                t.isDark ? "bg-white/[0.02]" : "bg-slate-50/70"
              }
            >
              <td className="px-2.5 py-1.5" colSpan={5}>
                <input
                  type="text"
                  value={draft.masterMixLabel ?? ""}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, masterMixLabel: e.target.value }))
                  }
                  placeholder="Master Mix / Buffer + Enzymes (optional)"
                  aria-label="Master mix label"
                  className={`w-full rounded border px-1.5 py-0.5 text-[11px] ${t.inputBg}`}
                />
              </td>
              <td className={`px-2 py-1.5 text-right text-[10.5px] ${t.textMuted}`}>
                Mix (µL)
              </td>
              <td className="px-2 py-1.5 text-right">
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  aria-label="Master mix volume (µL)"
                  value={draft.masterMixVolumeUl ?? 0}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      masterMixVolumeUl: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className={`w-16 rounded border px-1.5 py-0.5 text-right font-mono tabular-nums ${t.inputBg}`}
                />
              </td>
              <td className={`px-2.5 py-1.5 text-[10.5px] ${t.textMuted}`} colSpan={2}>
                Fixed reagents
              </td>
            </tr>

            {/* Water Fill Summary Row */}
            <tr
              className={
                calc.overfilled
                  ? t.isDark
                    ? "bg-rose-500/15 text-rose-200"
                    : "bg-rose-50 text-rose-800"
                  : t.isDark
                    ? "bg-indigo-500/10"
                    : "bg-indigo-50/60"
              }
            >
              <td className="px-2.5 py-1.5 font-semibold" colSpan={4}>
                Nuclease-Free H₂O (to {calc.totalVolumeUl} µL total)
              </td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                {calc.totalDnaMassNg.toFixed(1)} ng DNA
              </td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums">
                DNA {calc.totalDnaVolumeUl.toFixed(2)} µL
              </td>
              <td className="px-2 py-1.5 text-right font-mono tabular-nums font-bold">
                {calc.overfilled
                  ? `-${calc.excessUl.toFixed(2)} µL!`
                  : `${calc.waterFillUl.toFixed(2)} µL`}
              </td>
              <td className="px-2.5 py-1.5 text-[10.5px]" colSpan={2}>
                {calc.overfilled ? (
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Exceeds {calc.totalVolumeUl} µL total!
                  </span>
                ) : (
                  <span className={t.textMuted}>
                    Total: {(calc.totalDnaVolumeUl + calc.masterMixVolumeUl + calc.waterFillUl).toFixed(1)} µL
                  </span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
};
