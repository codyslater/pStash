import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Edit3,
  Minus,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  autoAnnotateConstruct,
  type Feature,
  type FeatureTemplate,
  type FeatureType,
  type Strand,
} from "@crackgene/bio-core";
import type { InspectorPanelProps } from "./types";
import {
  ALL_FEATURE_TYPES,
  FEATURE_SWATCHES,
  JEWEL_FEATURE_COLORS,
  getFeatureSpan,
  getPanelPalette,
  resolveFeatureColor,
} from "./panelTheme";

type FilterCategory =
  | "all"
  | "coding"
  | "regulatory"
  | "backbone"
  | "other";

const CATEGORY_TYPES: Record<Exclude<FilterCategory, "all" | "other">, Set<string>> = {
  coding: new Set(["CDS", "gene", "reporter", "tag", "signal_peptide", "linker", "exon"]),
  regulatory: new Set(["promoter", "enhancer", "RBS", "operator", "terminator", "polyA_signal", "regulatory"]),
  backbone: new Set(["rep_origin", "resistance", "oriT", "LTR", "MCS", "recombination_site"]),
};

interface FeatureFormState {
  name: string;
  type: FeatureType;
  start1: string;
  end1: string;
  strand: Strand;
  color: string;
  notes: string;
}

function makeDefaultForm(
  selection: InspectorPanelProps["selection"],
  seqLen: number
): FeatureFormState {
  const start = selection ? selection.start + 1 : 1;
  const end = selection ? selection.end : Math.min(seqLen, 300);
  return {
    name: "",
    type: "CDS",
    start1: String(Math.max(1, start)),
    end1: String(Math.max(1, end)),
    strand: 1,
    color: JEWEL_FEATURE_COLORS.CDS,
    notes: "",
  };
}

export const FeaturesPanel: React.FC<InspectorPanelProps> = ({
  construct,
  selection,
  theme,
  customFeatures,
  onSelectRange,
  onUpdateConstruct,
  onRotateOrigin,
}) => {
  const p = getPanelPalette(theme);
  const seqLen = construct.sequence.length;

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<FilterCategory>("all");
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FeatureFormState>(() =>
    makeDefaultForm(selection, seqLen)
  );
  const [statusBanner, setStatusBanner] = useState<{
    kind: "success" | "info";
    text: string;
  } | null>(null);

  useEffect(() => {
    setShowAddForm(false);
    setEditingId(null);
    setStatusBanner(null);
  }, [construct.id]);

  // Keep add-form coordinates synced with selection when opening fresh
  useEffect(() => {
    if (showAddForm && !editingId && selection) {
      setForm((prev) => ({
        ...prev,
        start1: String(selection.start + 1),
        end1: String(selection.end),
      }));
    }
  }, [selection, showAddForm, editingId]);

  const sortedFeatures = useMemo(() => {
    return [...construct.features]
      .map((feature) => ({
        feature,
        span: getFeatureSpan(feature, seqLen),
        color: resolveFeatureColor(feature),
      }))
      .sort((a, b) => a.span.start - b.span.start || b.span.length - a.span.length);
  }, [construct.features, seqLen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortedFeatures.filter(({ feature }) => {
      if (category !== "all") {
        if (category === "other") {
          const isKnown =
            CATEGORY_TYPES.coding.has(feature.type) ||
            CATEGORY_TYPES.regulatory.has(feature.type) ||
            CATEGORY_TYPES.backbone.has(feature.type);
          if (isKnown) return false;
        } else if (!CATEGORY_TYPES[category].has(feature.type)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        feature.name.toLowerCase().includes(q) ||
        feature.type.toLowerCase().includes(q) ||
        (feature.notes?.toLowerCase().includes(q) ?? false) ||
        (feature.label?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [sortedFeatures, query, category]);

  const handleAutoAnnotate = () => {
    const customTemplates: FeatureTemplate[] = (customFeatures ?? [])
      .filter((cf) => cf.moleculeType !== "protein" && cf.sequence.length > 0)
      .map((cf) => ({
        id: cf.id,
        name: cf.name,
        type: cf.type,
        sequence: cf.sequence,
        color: cf.color,
        strand: cf.strand,
        description: cf.notes,
      }));

    const result = autoAnnotateConstruct(construct, {
      customFeatures: customTemplates,
      preserveExisting: true,
    });

    if (result.newFeatures.length > 0) {
      onUpdateConstruct(result.construct);
      setStatusBanner({
        kind: "success",
        text: `Added ${result.newFeatures.length} feature${result.newFeatures.length === 1 ? "" : "s"} from COMMON_FEATURES${customTemplates.length > 0 ? ` + ${customTemplates.length} custom` : ""}.`,
      });
    } else {
      setStatusBanner({
        kind: "info",
        text: "All matching features are already annotated on this construct.",
      });
    }
  };

  const openAddForm = () => {
    setEditingId(null);
    setForm(makeDefaultForm(selection, seqLen));
    setShowAddForm(true);
  };

  const openEditForm = (feature: Feature) => {
    const span = getFeatureSpan(feature, seqLen);
    setEditingId(feature.id);
    setForm({
      name: feature.name,
      type: feature.type,
      start1: String(span.start + 1),
      end1: String(span.end),
      strand: feature.strand,
      color: resolveFeatureColor(feature),
      notes: feature.notes ?? "",
    });
    setShowAddForm(true);
  };

  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = form.name.trim();
    if (!trimmedName || seqLen === 0) return;

    const rawStart1 = Math.max(1, Math.min(seqLen, parseInt(form.start1, 10) || 1));
    const rawEnd1 = Math.max(1, Math.min(seqLen, parseInt(form.end1, 10) || seqLen));
    const start0 = rawStart1 - 1;
    const end0 = rawEnd1;

    const segments =
      start0 < end0
        ? [{ start: start0, end: end0 }]
        : construct.topology === "circular"
          ? [
              { start: start0, end: seqLen },
              { start: 0, end: end0 },
            ]
          : [{ start: Math.min(start0, end0), end: Math.max(start0 + 1, end0) }];

    const now = new Date().toISOString();
    if (editingId) {
      const updatedFeatures = construct.features.map((f) =>
        f.id === editingId
          ? {
              ...f,
              name: trimmedName,
              type: form.type,
              segments,
              strand: form.strand,
              color: form.color,
              notes: form.notes.trim() || undefined,
            }
          : f
      );
      onUpdateConstruct({
        ...construct,
        features: updatedFeatures,
        metadata: { ...construct.metadata, updatedAt: now },
      });
    } else {
      const newFeat: Feature = {
        id: `feat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmedName,
        type: form.type,
        segments,
        strand: form.strand,
        color: form.color,
        notes: form.notes.trim() || undefined,
      };
      onUpdateConstruct({
        ...construct,
        features: [...construct.features, newFeat],
        metadata: { ...construct.metadata, updatedAt: now },
      });
      onSelectRange(start0, end0);
    }

    setShowAddForm(false);
    setEditingId(null);
  };

  const handleDelete = (featureId: string) => {
    onUpdateConstruct({
      ...construct,
      features: construct.features.filter((f) => f.id !== featureId),
      metadata: { ...construct.metadata, updatedAt: new Date().toISOString() },
    });
    if (editingId === featureId) {
      setShowAddForm(false);
      setEditingId(null);
    }
  };

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header Toolbar */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold tracking-tight">Features</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-mono tabular-nums ${p.badgeNeutral}`}
            >
              {construct.features.length}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleAutoAnnotate}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
              title="Scan construct against COMMON_FEATURES and user custom feature libraries"
            >
              <Sparkles className="h-3 w-3" />
              Auto-Annotate
            </button>
            <button
              type="button"
              onClick={openAddForm}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>
        </div>

        {/* Search input */}
        <div className="relative">
          <Search
            className={`pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${p.textMuted}`}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter features by name, type, or note..."
            className={`w-full rounded-md py-1.5 pl-8 pr-7 text-xs ${p.input}`}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className={`absolute right-2 top-1/2 -translate-y-1/2 ${p.textMuted} hover:text-indigo-400`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Category Filter Pills */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["all", "All"],
              ["coding", "CDS / Tags"],
              ["regulatory", "Promoters"],
              ["backbone", "Origins / Res"],
              ["other", "Other"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setCategory(key)}
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                category === key ? p.chipActive : p.chipInactive
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Status Banner */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${
            statusBanner.kind === "success"
              ? p.isDark
                ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300"
                : "border-emerald-200 bg-emerald-50 text-emerald-800"
              : p.isDark
                ? "border-indigo-500/20 bg-indigo-500/10 text-indigo-300"
                : "border-indigo-200 bg-indigo-50 text-indigo-800"
          }`}
        >
          <span className="flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 shrink-0" />
            {statusBanner.text}
          </span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="opacity-70 hover:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Inline Add / Edit Form */}
      {showAddForm && (
        <form
          onSubmit={handleSaveForm}
          className={`border-b ${p.border} ${p.surface} px-3 py-2.5 space-y-2`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-400">
              {editingId ? "Edit Feature" : "New Feature"}
              {!editingId && selection && (
                <span className={`ml-1.5 font-mono normal-case ${p.textMuted}`}>
                  (from selection {selection.start + 1}..{selection.end})
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                setEditingId(null);
              }}
              className={`rounded p-0.5 ${p.buttonGhost}`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="col-span-2">
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                Feature Name
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. eGFP, T7 promoter, 6xHis"
                className={`w-full rounded-md px-2 py-1 text-xs ${p.input}`}
              />
            </div>

            <div>
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                Type
              </label>
              <select
                value={form.type}
                onChange={(e) => {
                  const nextType = e.target.value as FeatureType;
                  setForm({
                    ...form,
                    type: nextType,
                    color: JEWEL_FEATURE_COLORS[nextType] ?? form.color,
                  });
                }}
                className={`w-full rounded-md px-2 py-1 text-xs ${p.input}`}
              >
                {ALL_FEATURE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                Strand
              </label>
              <div className="grid grid-cols-3 gap-1">
                {([1, -1, 0] as Strand[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setForm({ ...form, strand: st })}
                    className={`rounded-md py-1 text-[11px] font-mono ${
                      form.strand === st ? p.chipActive : p.chipInactive
                    }`}
                  >
                    {st === 1 ? "+1 →" : st === -1 ? "-1 ←" : "None"}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                Start (1-indexed)
              </label>
              <input
                type="number"
                min={1}
                max={Math.max(1, seqLen)}
                value={form.start1}
                onChange={(e) => setForm({ ...form, start1: e.target.value })}
                className={`w-full rounded-md px-2 py-1 font-mono text-xs tabular-nums ${p.input}`}
              />
            </div>

            <div>
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                End (1-indexed)
              </label>
              <input
                type="number"
                min={1}
                max={Math.max(1, seqLen)}
                value={form.end1}
                onChange={(e) => setForm({ ...form, end1: e.target.value })}
                className={`w-full rounded-md px-2 py-1 font-mono text-xs tabular-nums ${p.input}`}
              />
            </div>

            <div className="col-span-2">
              <label className={`mb-1 block text-[10px] font-medium ${p.textMuted}`}>
                Color
              </label>
              <div className="flex items-center gap-1.5">
                {FEATURE_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setForm({ ...form, color: hex })}
                    className={`h-4 w-4 rounded-full transition-transform ${
                      form.color.toLowerCase() === hex.toLowerCase()
                        ? "scale-125 ring-2 ring-white/80"
                        : "opacity-80 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  />
                ))}
              </div>
            </div>

            <div className="col-span-2">
              <label className={`mb-0.5 block text-[10px] font-medium ${p.textMuted}`}>
                Notes (optional)
              </label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Annotation notes..."
                className={`w-full rounded-md px-2 py-1 text-xs ${p.input}`}
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                setEditingId(null);
              }}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
            >
              {editingId ? "Save Changes" : "Add Feature"}
            </button>
          </div>
        </form>
      )}

      {/* Feature List */}
      <div className={`flex-1 overflow-y-auto divide-y ${p.divider}`}>
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              {construct.features.length === 0
                ? "No features annotated yet"
                : "No features match your filter"}
            </p>
            <p className={`mt-1 text-[11px] ${p.textMuted}`}>
              {construct.features.length === 0
                ? 'Click "Auto-Annotate" to detect promoters, origins, markers, and tags.'
                : "Try clearing the search box or switching category."}
            </p>
          </div>
        ) : (
          filtered.map(({ feature, span, color }) => {
            const isSelected =
              selection !== null &&
              selection.start === span.start &&
              selection.end === span.end;
            const aaLen =
              feature.type === "CDS" && span.length >= 3
                ? Math.floor(span.length / 3)
                : null;

            return (
              <div
                key={feature.id}
                onClick={() => onSelectRange(span.start, span.end)}
                className={`group flex cursor-pointer items-start gap-2.5 px-3 py-2 transition-colors ${
                  isSelected
                    ? p.isDark
                      ? "bg-indigo-500/15"
                      : "bg-indigo-50/90"
                    : p.surfaceHover
                }`}
              >
                {/* Jewel color dot */}
                <span
                  className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full shadow-xs"
                  style={{
                    backgroundColor: color,
                    boxShadow: p.isDark ? `0 0 8px ${color}66` : undefined,
                  }}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-semibold">
                      {feature.label || feature.name}
                    </span>
                    <span
                      className="shrink-0 rounded px-1.5 py-0.2 text-[10px] font-medium"
                      style={{
                        backgroundColor: `${color}${p.isDark ? "22" : "18"}`,
                        color: p.isDark ? color : color,
                      }}
                    >
                      {feature.type}
                    </span>
                  </div>

                  <div
                    className={`mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] tabular-nums ${p.textMuted}`}
                  >
                    <span>
                      {span.start + 1}..{span.end}
                      {span.wrapsOrigin ? " (wrap)" : ""}
                    </span>
                    <span className="inline-flex items-center gap-0.5">
                      {feature.strand === 1 ? (
                        <ArrowRight className="h-3 w-3 text-emerald-400" />
                      ) : feature.strand === -1 ? (
                        <ArrowLeft className="h-3 w-3 text-amber-400" />
                      ) : (
                        <Minus className="h-3 w-3" />
                      )}
                      {feature.strand === 1 ? "fwd" : feature.strand === -1 ? "rev" : "none"}
                    </span>
                    <span>{span.length.toLocaleString()} bp</span>
                    {aaLen !== null && <span>{aaLen} aa</span>}
                  </div>

                  {feature.notes && (
                    <p className={`mt-0.5 truncate text-[10px] ${p.textMuted}`}>
                      {feature.notes}
                    </p>
                  )}
                </div>

                {/* Hover actions */}
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  {construct.topology === "circular" && onRotateOrigin && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRotateOrigin(span.start);
                      }}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title={`Set origin to ${feature.name} start (bp ${span.start + 1})`}
                    >
                      <RotateCw className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEditForm(feature);
                    }}
                    className={`rounded p-1 ${p.buttonGhost}`}
                    title="Edit feature"
                  >
                    <Edit3 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(feature.id);
                    }}
                    className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-400"
                    title="Delete feature"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
