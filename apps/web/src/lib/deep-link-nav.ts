import { parsePStashDeepLink, type Construct, type Feature } from "@pstash/bio-core";
import type { InspectorTab } from "../components/panels/types";
import { useWorkbenchStore } from "../store/workbench-store";

const ALLOWED_INSPECTOR_TABS = new Set<InspectorTab>([
  "features",
  "enzymes",
  "primers",
  "verify",
  "crispr",
  "codon",
  "gel",
  "protein",
  "history",
]);

function resolveFeatureSpan(
  construct: Construct,
  feature: Feature,
): { start: number; end: number; wrapsOrigin: boolean } | null {
  const segs = feature.segments;
  if (!segs || segs.length === 0) return null;

  if (segs.length === 1) {
    const s = segs[0];
    return { start: s.start, end: s.end, wrapsOrigin: s.start > s.end };
  }

  const seqLen = construct.sequence.length;
  const first = segs[0];
  const last = segs[segs.length - 1];
  if (seqLen > 0 && first.end === seqLen && last.start === 0) {
    return { start: first.start, end: last.end, wrapsOrigin: true };
  }

  let minStart = segs[0].start;
  let maxEnd = segs[0].end;
  for (let i = 1; i < segs.length; i++) {
    if (segs[i].start < minStart) minStart = segs[i].start;
    if (segs[i].end > maxEnd) maxEnd = segs[i].end;
  }
  return { start: minStart, end: maxEnd, wrapsOrigin: minStart > maxEnd };
}

function findConstructByParam(
  constructs: Construct[],
  query: string,
): Construct | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const exactId = constructs.find((c) => c.id === trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  const exactName = constructs.find((c) => c.name.trim().toLowerCase() === lower);
  if (exactName) return exactName;
  const withoutExt = lower.replace(/\.(dna|gb|gbk|ape|fasta|fa|json)$/i, "");
  return (
    constructs.find((c) => c.name.trim().toLowerCase() === withoutExt) ?? null
  );
}

/**
 * Parse and execute a validated read-only `pstash://open?...` navigation deep link
 * against the active workbench store.
 */
export function applyPStashDeepLink(rawUrl: string): boolean {
  const target = parsePStashDeepLink(rawUrl);
  if (!target) return false;

  const store = useWorkbenchStore.getState();

  let targetConstruct: Construct | null =
    store.constructs.find((c) => c.id === store.activeConstructId) ?? null;

  if (target.construct) {
    const matched = findConstructByParam(store.constructs, target.construct);
    if (matched) {
      store.selectConstruct(matched.id);
      targetConstruct = matched;
    } else {
      targetConstruct = null;
      store.addToast({
        kind: "warning",
        title: "Construct not found in open vault",
        description: `Open the vault containing "${target.construct}" to view it.`,
      });
    }
  }

  if (target.feature && targetConstruct) {
    const featNeedle = target.feature.trim().toLowerCase();
    const matchedFeat =
      targetConstruct.features.find((f) => f.name.trim() === target.feature!.trim()) ??
      targetConstruct.features.find(
        (f) =>
          f.name.trim().toLowerCase() === featNeedle ||
          (f.label?.trim().toLowerCase() ?? "") === featNeedle,
      );
    if (matchedFeat) {
      const span = resolveFeatureSpan(targetConstruct, matchedFeat);
      if (span) {
        store.selectRange(span.start, span.end, span.wrapsOrigin, true);
      }
    }
  } else if (target.range && targetConstruct) {
    store.selectRange(
      target.range.start,
      target.range.end,
      Boolean(target.range.wrapsOrigin),
      true,
    );
  }

  if (target.view) {
    store.setViewMode(target.view);
  }

  if (target.tab && ALLOWED_INSPECTOR_TABS.has(target.tab as InspectorTab)) {
    store.setRightInspectorTab(target.tab as InspectorTab);
    store.setRightInspectorOpen(true);
  }

  if (target.entity) {
    store.openLimsEntity(target.entity);
  }

  if (target.note) {
    const needle = target.note.trim().toLowerCase();
    const matchedNote =
      store.notes.find((n) => n.id === target.note!.trim()) ??
      store.notes.find((n) => n.id === `note-daily-${target.note!.trim()}`) ??
      store.notes.find(
        (n) =>
          n.updatedAt.slice(0, 10) === target.note!.trim() ||
          n.title.toLowerCase().startsWith(needle),
      ) ??
      store.notes.find((n) => n.title.trim().toLowerCase() === needle) ??
      store.notes.find((n) => n.title.toLowerCase().includes(needle));
    if (matchedNote) {
      store.selectNote(matchedNote.id);
      if (!target.view) {
        store.setViewMode("notebook");
      }
    } else {
      store.addToast({
        kind: "warning",
        title: "Lab note not found in open vault",
        description: `No matching note for "${target.note}".`,
      });
    }
  }

  return true;
}
