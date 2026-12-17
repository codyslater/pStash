/**
 * Full Read + Write SnapGene Binary TLV Codec (.dna, .rna, .prot, .ftrs).
 *
 * Implements the 19-byte SnapGene cookie (`0x09 00 00 00 0E "SnapGene"` + header),
 * DNA/RNA/Protein sequence packets (`0x00`, `0x20`, `0x15`), Features XML (`0x0A`),
 * Primers XML (`0x05`), Notes XML (`0x06`), History Tree XML (`0x07`),
 * History Node blobs (`0x0B`), Oligos (`0x11`), Alignments/Colors (`0x14`),
 * and lossless verbatim preservation of unknown TLV packets in
 * `construct.metadata.preservedSnapGenePackets`.
 */

import type {
  AlignmentRecord,
  CloningHistoryNode,
  Construct,
  Feature,
  FeatureSegment,
  FeatureType,
  HistoryOperation,
  MoleculeType,
  Primer,
  Strand,
  Topology,
} from "../types/construct";
import {
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  createBaseConstruct,
  decodeLatin1,
  decodeUtf8,
  defaultFeatureColor,
  encodeUtf8,
  escapeXml,
  fileExtension,
  fileStem,
  makeSlugId,
  normalizeFeatureType,
  normalizeOneBasedRange,
  resolveColor,
  reverseComplement,
  snapGeneDirToStrand,
  strandToSnapGeneDir,
  stripHtmlTags,
  toUint8Array,
  unescapeXml,
} from "./utils";

import { inflateRaw, inflateZlib } from "./zip";

const SNAPGENE_MAGIC = "SnapGene";
const ECOKI_TAG = "methylation:ecoKI";

// Packet IDs that pStash regenerates on write (note: 0x01 Compressed DNA is NOT regenerated so unknown 0x01 payloads are preserved verbatim)
const REGENERATED_PACKETS = new Set<number>([
  0x00, // DNA sequence
  0x05, // Primers XML
  0x06, // Notes XML
  0x07, // History Tree XML
  0x09, // Cookie
  0x0a, // Features XML
  0x15, // Protein sequence
  0x20, // RNA sequence
]);

export interface SnapGeneCookie {
  seqType: number; // 1=DNA, 2=Protein, 3=RNA
  exportVersion: number;
  importVersion: number;
}

export interface SnapGeneSequenceFlags {
  circular: boolean;
  doubleStranded: boolean;
  dam: boolean;
  dcm: boolean;
  ecoKI: boolean;
}

export interface SnapGeneParseDetails {
  construct: Construct;
  cookie: SnapGeneCookie;
  flags: SnapGeneSequenceFlags;
  packetTypesSeen: number[];
}

export interface SnapGeneWriteOptions {
  format?: "dna" | "rna" | "prot" | "ftrs";
  exportVersion?: number;
  importVersion?: number;
  ecoKI?: boolean;
}

export interface SnapGeneCommonFeature {
  id: string;
  name: string;
  type: FeatureType;
  sequence: string;
  moleculeType: "DNA" | "RNA" | "protein";
  strand: Strand;
  color: string;
  notes?: string;
  qualifiers?: Record<string, string[]>;
  sourceFile: string;
}

// ============================================================================
// Lightweight Pure-TS XML Helpers for SnapGene Packet Payloads
// ============================================================================

function parseXmlAttrs(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1]] = unescapeXml(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function findTagEnd(xml: string, startIdx: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = startIdx; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

interface ScannedXmlTag {
  index: number;
  end: number;
  isClose: boolean;
  selfClosing: boolean;
  rawHeader: string;
}

/**
 * Quote-aware XML tag scanner that finds the next opening or closing `<tagName ...>`
 * starting at `fromPos`, ignoring `>` inside single- or double-quoted attribute values.
 */
function findNextTag(
  xml: string,
  tagName: string,
  fromPos: number,
  caseInsensitive = false
): ScannedXmlTag | null {
  const target = caseInsensitive ? tagName.toLowerCase() : tagName;
  let pos = fromPos;

  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) return null;

    // Skip XML comments, CDATA, and processing instructions
    if (xml.startsWith("<!--", lt)) {
      const endComment = xml.indexOf("-->", lt + 4);
      pos = endComment === -1 ? xml.length : endComment + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const endCdata = xml.indexOf("]]>", lt + 9);
      pos = endCdata === -1 ? xml.length : endCdata + 3;
      continue;
    }
    if (xml[lt + 1] === "?") {
      const endPi = xml.indexOf("?>", lt + 2);
      pos = endPi === -1 ? xml.length : endPi + 2;
      continue;
    }

    // Only match opening/closing XML tags whose boundaries are outside quotes.
    const nextChar = xml[lt + 1];
    const isTagLike =
      (nextChar !== undefined && /[A-Za-z_:]/.test(nextChar)) ||
      (nextChar === "/" && xml[lt + 2] !== undefined && /[A-Za-z_:]/.test(xml[lt + 2]));

    let cursor = lt + 1;
    const isClose = nextChar === "/";
    if (isClose) cursor++;

    const nameEnd = cursor + tagName.length;
    const candidate = nameEnd <= xml.length ? xml.slice(cursor, nameEnd) : "";
    const matchesName =
      nameEnd <= xml.length &&
      (caseInsensitive ? candidate.toLowerCase() === target : candidate === target);

    if (matchesName) {
      const nextCh = xml[nameEnd];
      if (
        nextCh === ">" ||
        nextCh === "/" ||
        nextCh === " " ||
        nextCh === "\t" ||
        nextCh === "\r" ||
        nextCh === "\n"
      ) {
        const tagEnd = findTagEnd(xml, nameEnd);
        if (tagEnd === -1) return null;
        const rawHeader = xml.slice(nameEnd, tagEnd);
        const selfClosing = !isClose && rawHeader.trimEnd().endsWith("/");
        return {
          index: lt,
          end: tagEnd + 1,
          isClose,
          selfClosing,
          rawHeader,
        };
      }
    }

    if (isTagLike) {
      const skipEnd = findTagEnd(xml, cursor);
      if (skipEnd !== -1) {
        pos = skipEnd + 1;
        continue;
      }
    }

    pos = lt + 1;
  }

  return null;
}

function getTagText(xml: string, tag: string): string | undefined {
  let pos = 0;
  while (pos < xml.length) {
    const open = findNextTag(xml, tag, pos, true);
    if (!open) return undefined;
    if (open.isClose) {
      pos = open.end;
      continue;
    }
    if (open.selfClosing) {
      return "";
    }
    let depth = 1;
    let scanPos = open.end;
    while (scanPos < xml.length) {
      const tok = findNextTag(xml, tag, scanPos, true);
      if (!tok) return undefined;
      if (tok.isClose) {
        depth--;
        if (depth === 0) {
          return unescapeXml(xml.slice(open.end, tok.index)).trim();
        }
      } else if (!tok.selfClosing) {
        depth++;
      }
      scanPos = tok.end;
    }
    return undefined;
  }
  return undefined;
}

interface XmlElementNode {
  tag: string;
  attrs: Record<string, string>;
  body: string;
}

/** Extract top-level occurrences of a named element (quote-aware, supports nested & self-closing elements). */
function extractTopLevelElements(xml: string, tagName: string): XmlElementNode[] {
  const results: XmlElementNode[] = [];
  const closeTag = `</${tagName}>`;
  let searchPos = 0;

  while (searchPos < xml.length) {
    const open = findNextTag(xml, tagName, searchPos, false);
    if (!open) break;
    if (open.isClose) {
      searchPos = open.end;
      continue;
    }

    const trimmedHeader = open.rawHeader.trimEnd();
    const attrPart = open.selfClosing ? trimmedHeader.slice(0, -1) : open.rawHeader;
    const attrs = parseXmlAttrs(attrPart);
    const afterOpen = open.end;

    if (open.selfClosing) {
      results.push({ tag: tagName, attrs, body: "" });
      searchPos = afterOpen;
      continue;
    }

    // Track nesting depth to find the matching closing tag
    let depth = 1;
    let scanPos = afterOpen;
    let bodyEnd = xml.length;
    let nextPos = xml.length;

    while (scanPos < xml.length) {
      const tok = findNextTag(xml, tagName, scanPos, false);
      if (!tok) break;
      if (tok.isClose) {
        depth--;
        if (depth === 0) {
          bodyEnd = tok.index;
          nextPos = tok.end;
          break;
        }
      } else if (!tok.selfClosing) {
        depth++;
      }
      scanPos = tok.end;
    }

    if (depth > 0) {
      const fallbackClose = xml.indexOf(closeTag, afterOpen);
      if (fallbackClose >= 0) {
        bodyEnd = fallbackClose;
        nextPos = fallbackClose + closeTag.length;
      }
    }

    results.push({
      tag: tagName,
      attrs,
      body: xml.slice(afterOpen, bodyEnd),
    });
    searchPos = nextPos;
  }

  return results;
}

// ============================================================================
// Packet Decoders
// ============================================================================

function decodeFeaturesXml(
  xml: string,
  seqLen: number,
  circular: boolean
): Feature[] {
  const features: Feature[] = [];
  const featureEls = extractTopLevelElements(xml, "Feature");

  for (let idx = 0; idx < featureEls.length; idx++) {
    const el = featureEls[idx];
    const name = el.attrs.name || `Feature_${idx + 1}`;
    const type = normalizeFeatureType(el.attrs.type);
    const strand = snapGeneDirToStrand(el.attrs.directionality);

    // Segments
    const segEls = extractTopLevelElements(el.body, "Segment");
    const segments: FeatureSegment[] = [];
    let color: string | undefined;

    for (const segEl of segEls) {
      if (segEl.attrs.type === "gap") continue;
      if (!color && segEl.attrs.color) {
        color = resolveColor(segEl.attrs.color, type);
      }
      const rangeStr = segEl.attrs.range;
      if (rangeStr) {
        const rangeMatch = /^(\d+)-(\d+)$/.exec(rangeStr.trim());
        if (rangeMatch) {
          const s1 = parseInt(rangeMatch[1], 10);
          const e1 = parseInt(rangeMatch[2], 10);
          segments.push(...normalizeOneBasedRange(s1, e1, seqLen, circular));
        }
      }
    }

    // Qualifiers (<Q name="..."><V text="..." | int="..."/></Q>)
    const qualifiers: Record<string, string[]> = {};
    const qEls = extractTopLevelElements(el.body, "Q");
    for (const qEl of qEls) {
      const rawQName = qEl.attrs.name;
      if (!rawQName) continue;
      const qName = rawQName.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").trim();
      if (!qName || qName.startsWith("_")) continue;
      const vEls = extractTopLevelElements(qEl.body, "V");
      const values: string[] = [];
      for (const vEl of vEls) {
        if (vEl.attrs.text !== undefined) {
          const cleaned = stripHtmlTags(vEl.attrs.text);
          if (cleaned) values.push(cleaned);
        } else if (vEl.attrs.predef !== undefined) {
          const cleaned = stripHtmlTags(vEl.attrs.predef);
          if (cleaned) values.push(cleaned);
        } else if (vEl.attrs.int !== undefined) {
          values.push(vEl.attrs.int);
        } else if (vEl.body.trim()) {
          const cleaned = stripHtmlTags(unescapeXml(vEl.body.trim()));
          if (cleaned) values.push(cleaned);
        }
      }
      if (values.length > 0) {
        if (!qualifiers[qName]) qualifiers[qName] = [];
        qualifiers[qName].push(...values);
      }
    }

    const rawNote = qualifiers.note?.[0];
    const notes = rawNote ? stripHtmlTags(rawNote) : undefined;
    const label = qualifiers.label?.[0];
    const translTableStr = qualifiers.transl_table?.[0];
    const translationTable = translTableStr ? parseInt(translTableStr, 10) : undefined;

    if (!color) {
      color = defaultFeatureColor(type);
    }

    features.push({
      id: makeSlugId("feat", name, idx),
      name,
      type,
      segments: segments.length > 0 ? segments : [{ start: 0, end: Math.min(1, seqLen) }],
      strand,
      color,
      ...(notes ? { notes } : {}),
      ...(label && label !== name ? { label } : {}),
      ...(translationTable && !Number.isNaN(translationTable) ? { translationTable } : {}),
      ...(Object.keys(qualifiers).length > 0 ? { qualifiers } : {}),
    });
  }

  return features;
}

function decodePrimersXml(xml: string, seqLen: number): Primer[] {
  const primers: Primer[] = [];
  const hybParams = extractTopLevelElements(xml, "HybridizationParams")[0];
  const minMatchLen = hybParams?.attrs.minContinuousMatchLen
    ? parseInt(hybParams.attrs.minContinuousMatchLen, 10)
    : 0;
  const minMeltTemp = hybParams?.attrs.minMeltingTemperature
    ? parseFloat(hybParams.attrs.minMeltingTemperature)
    : 0;

  const primerEls = extractTopLevelElements(xml, "Primer");

  for (let idx = 0; idx < primerEls.length; idx++) {
    const el = primerEls[idx];
    const name = el.attrs.name || `Primer_${idx + 1}`;
    const sequence = (el.attrs.sequence || "").replace(/\s+/g, "").toUpperCase();
    if (!sequence) continue;

    const description = el.attrs.description ? stripHtmlTags(el.attrs.description) : undefined;
    const color = el.attrs.color ? resolveColor(el.attrs.color, "primer_bind") : "#14B8A6";

    const allSites = extractTopLevelElements(el.body, "BindingSite");
    const nonSimplifiedSites = allSites.filter((s) => s.attrs.simplified !== "1");
    const sites = nonSimplifiedSites.length > 0 ? nonSimplifiedSites : allSites;

    let start = 0;
    let end = Math.min(sequence.length, seqLen);
    let strand: 1 | -1 = 1;
    let tailLength: number | undefined;
    let tmAttr = el.attrs.meltingTemperature
      ? parseFloat(el.attrs.meltingTemperature)
      : undefined;

    if (sites.length > 0) {
      const meetsHybParams = (s: XmlElementNode): boolean => {
        const annealedLen = (s.attrs.annealedBases ?? "").length;
        const tmVal = s.attrs.meltingTemperature
          ? parseFloat(s.attrs.meltingTemperature)
          : undefined;
        if (minMatchLen > 0 && s.attrs.annealedBases !== undefined && annealedLen < minMatchLen) {
          return false;
        }
        if (
          minMeltTemp > 0 &&
          tmVal !== undefined &&
          !Number.isNaN(tmVal) &&
          tmVal < minMeltTemp
        ) {
          return false;
        }
        return true;
      };

      const siteIdx = Math.max(0, sites.findIndex(meetsHybParams));
      const site = sites[siteIdx];
      const loc = site.attrs.location;
      if (loc) {
        const m = /^(\d+)-(\d+)$/.exec(loc.trim());
        if (m) {
          start = Math.max(0, parseInt(m[1], 10) - 1);
          end = Math.min(seqLen || parseInt(m[2], 10), parseInt(m[2], 10));
        }
      }
      // If an origin-wrapping primer was encoded as two contiguous same-strand BindingSite elements
      // (`s1-seqLen` followed by `1-e2`), merge them back into a wrapping [start, end) pair.
      // Never merge off-target BindingSites on a different strand.
      const nextSite = sites[siteIdx + 1];
      if (nextSite && seqLen > 0) {
        const sameStrand =
          (nextSite.attrs.boundStrand ?? "0") === (site.attrs.boundStrand ?? "0");
        const loc2 = nextSite.attrs.location;
        const m2 = loc2 ? /^(\d+)-(\d+)$/.exec(loc2.trim()) : null;
        if (sameStrand && m2 && end === seqLen && parseInt(m2[1], 10) === 1) {
          end = Math.min(seqLen, parseInt(m2[2], 10));
        }
      }
      if (site.attrs.meltingTemperature !== undefined) {
        const siteTm = parseFloat(site.attrs.meltingTemperature);
        if (!Number.isNaN(siteTm)) tmAttr = siteTm;
      }
      const bs = site.attrs.boundStrand;
      if (bs === "1" || bs === "-1" || bs === "bottom") {
        strand = -1;
      } else {
        strand = 1;
      }
      const annealed = site.attrs.annealedBases;
      if (annealed && annealed.length < sequence.length) {
        tailLength = sequence.length - annealed.length;
      }
    } else if (el.attrs.hybridizedRange) {
      const m = /^(\d+)-(\d+)$/.exec(el.attrs.hybridizedRange.trim());
      if (m) {
        start = Math.max(0, parseInt(m[1], 10) - 1);
        end = Math.min(seqLen || parseInt(m[2], 10), parseInt(m[2], 10));
      }
    }

    primers.push({
      id: makeSlugId("primer", name, idx),
      name,
      sequence,
      start,
      end,
      strand,
      ...(tailLength !== undefined && tailLength > 0 ? { tailLength } : {}),
      ...(tmAttr !== undefined && !Number.isNaN(tmAttr) ? { tm: tmAttr } : {}),
      color,
      ...(description ? { notes: description } : {}),
    });
  }

  return primers;
}

function decodeNotesXml(xml: string): {
  uuid?: string;
  description?: string;
  customMapLabel?: string;
  createdAt?: string;
  updatedAt?: string;
  confirmedExperimentally?: boolean;
  tags: string[];
  notesText?: string;
} {
  const uuid = getTagText(xml, "UUID");
  const rawDesc = getTagText(xml, "Description");
  const rawComments = getTagText(xml, "Comments");
  const customMapLabel = getTagText(xml, "CustomMapLabel");
  const createdAt = getTagText(xml, "Created");
  const updatedAt = getTagText(xml, "LastModified");
  const confirmed = getTagText(xml, "ConfirmedExperimentally");
  const seqClass = getTagText(xml, "SequenceClass");

  const tags: string[] = [];
  if (seqClass) tags.push(`snapgene:${seqClass.toLowerCase()}`);

  const descClean = rawDesc ? stripHtmlTags(rawDesc) : undefined;
  const commentsClean = rawComments ? stripHtmlTags(rawComments) : undefined;
  const labelClean = customMapLabel ? stripHtmlTags(customMapLabel) : undefined;

  return {
    ...(uuid ? { uuid } : {}),
    ...(descClean ? { description: descClean } : commentsClean ? { description: commentsClean } : {}),
    ...(labelClean ? { customMapLabel: labelClean } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    confirmedExperimentally: confirmed === "1" || confirmed === "true",
    tags,
    ...(commentsClean ? { notesText: commentsClean } : {}),
  };
}

function mapSnapGeneOperation(op?: string): HistoryOperation {
  if (!op) return "import";
  const lower = op.toLowerCase();
  if (lower.includes("crispr")) return "crispr_edit";
  if (lower.includes("domesticat")) return "domestication";
  if (lower.includes("codon") || lower.includes("optimiz")) return "codon_optimization";
  if (lower.includes("combinatorial")) return "combinatorial_batch";
  if (lower.includes("gibson")) return "gibson_assembly";
  if (lower.includes("golden")) return "golden_gate";
  if (lower.includes("pcr") || lower.includes("amplify")) return "pcr_amplification";
  if (lower.includes("ligat") || lower.includes("digest") || lower.includes("insert")) {
    return "restriction_ligation";
  }
  if (lower.includes("muta")) return "site_directed_mutagenesis";
  if (lower.includes("gateway")) return "gateway_recombination";
  if (lower.includes("topo")) return "topo_cloning";
  if (lower.includes("linear")) return "linearize";
  if (lower.includes("circular")) return "circularize";
  if (lower.includes("edit") || lower.includes("replace") || lower.includes("delete")) {
    return "edit";
  }
  if (lower.includes("create") || lower.includes("new")) return "create";
  return "import";
}

function decodeHistoryTreeXml(xml: string): CloningHistoryNode[] {
  const nodes: CloningHistoryNode[] = [];

  function walk(fragment: string): string[] {
    const nodeEls = extractTopLevelElements(fragment, "Node");
    const ids: string[] = [];
    for (const el of nodeEls) {
      const id = el.attrs.ID
        ? el.attrs.ID.startsWith("sg-node-")
          ? el.attrs.ID
          : `sg-node-${el.attrs.ID}`
        : makeSlugId("sg-node", el.attrs.name ?? "step", nodes.length);
      ids.push(id);

      // Extract child <Node> elements inside <InputSeq> or directly inside <Node>
      const inputSeqEls = extractTopLevelElements(el.body, "InputSeq");
      const parentIds: string[] = [];
      const parentNames: string[] = [];
      if (inputSeqEls.length > 0) {
        for (const inp of inputSeqEls) {
          const childNodes = extractTopLevelElements(inp.body, "Node");
          if (childNodes.length > 0) {
            for (const c of childNodes) {
              if (c.attrs.name) parentNames.push(c.attrs.name);
            }
            parentIds.push(...walk(inp.body));
          } else {
            // Self-closing <InputSeq refID="..." name="..."/> DAG parent link
            const refId = inp.attrs.refID ?? inp.attrs.ID;
            if (refId) {
              parentIds.push(refId.startsWith("sg-node-") ? refId : `sg-node-${refId}`);
            }
            if (inp.attrs.name) {
              parentNames.push(inp.attrs.name);
            }
          }
        }
      } else {
        // Direct nested <Node> children (only when no <InputSeq> wrapper exists, avoiding duplication)
        const directChildren = extractTopLevelElements(el.body, "Node");
        for (const dc of directChildren) {
          if (dc.attrs.name) parentNames.push(dc.attrs.name);
        }
        if (directChildren.length > 0) {
          parentIds.push(...walk(el.body));
        }
      }

      // Extract optional <SourceSpan> provenance ranges
      const sourceSpanEls = extractTopLevelElements(el.body, "SourceSpan");
      const sourceSpans: NonNullable<CloningHistoryNode["sourceSpans"]> = [];
      for (const sp of sourceSpanEls) {
        const parentId = sp.attrs.parentId;
        const parentName = sp.attrs.parentName ?? parentId ?? "";
        const pStart = parseInt(sp.attrs.parentStart ?? "", 10);
        const pEnd = parseInt(sp.attrs.parentEnd ?? "", 10);
        const cStart = parseInt(sp.attrs.childStart ?? "", 10);
        const cEnd = parseInt(sp.attrs.childEnd ?? "", 10);
        if (
          parentId &&
          !Number.isNaN(pStart) &&
          !Number.isNaN(pEnd) &&
          !Number.isNaN(cStart) &&
          !Number.isNaN(cEnd)
        ) {
          sourceSpans.push({
            parentId,
            parentName,
            parentStart: pStart,
            parentEnd: pEnd,
            childStart: cStart,
            childEnd: cEnd,
            ...(sp.attrs.inverted === "1" ? { inverted: true } : {}),
            ...(sp.attrs.color ? { color: sp.attrs.color } : {}),
          });
        }
      }

      // Extract enzymes and oligos mentioned in this node
      const enzymesUsed: string[] = [];
      const enzymeEls = extractTopLevelElements(el.body, "Enzyme");
      for (const enz of enzymeEls) {
        if (enz.attrs.name) enzymesUsed.push(enz.attrs.name);
      }
      const primersUsed: string[] = [];
      const oligoEls = extractTopLevelElements(el.body, "Oligo");
      for (const ol of oligoEls) {
        if (ol.attrs.name) primersUsed.push(ol.attrs.name);
      }

      const op = mapSnapGeneOperation(el.attrs.operation);
      const summary =
        el.attrs.summary ||
        (el.attrs.operation
          ? `${el.attrs.operation}: ${el.attrs.name ?? "construct"}`
          : `SnapGene node: ${el.attrs.name ?? id}`);

      nodes.push({
        id,
        timestamp: el.attrs.timestamp || new Date().toISOString(),
        operation: op,
        summary,
        parentIds,
        ...(parentNames.length > 0 ? { parentNames } : {}),
        ...(enzymesUsed.length > 0 ? { enzymesUsed } : {}),
        ...(primersUsed.length > 0 ? { primersUsed } : {}),
        ...(sourceSpans.length > 0 ? { sourceSpans } : {}),
      });
    }
    return ids;
  }

  walk(xml);
  return nodes;
}

function decodeAlignmentsXml(xml: string): AlignmentRecord[] {
  const records: AlignmentRecord[] = [];
  const seqEls = extractTopLevelElements(xml, "Sequence");
  for (let i = 0; i < seqEls.length; i++) {
    const el = seqEls[i];
    const readName = el.attrs.name || `AlignedRead_${i + 1}`;
    const start = el.attrs.start ? Math.max(0, parseInt(el.attrs.start, 10) - 1) : 0;
    const end = el.attrs.end ? parseInt(el.attrs.end, 10) : 0;
    const strand: 1 | -1 = el.attrs.strand === "-1" || el.attrs.reversed === "1" ? -1 : 1;
    records.push({
      id: makeSlugId("aln", readName, i),
      readName,
      readFormat: "ab1",
      strand,
      refStart: start,
      refEnd: end,
      alignedLength: Math.max(0, end - start),
      identityPercent: el.attrs.identity ? parseFloat(el.attrs.identity) : 100,
      variants: [],
      passed: true,
      createdAt: new Date().toISOString(),
    });
  }
  return records;
}

// ============================================================================
// Main SnapGene Binary Reader
// ============================================================================

/**
 * Parse a SnapGene binary file (`.dna`, `.rna`, `.prot`, `.ftrs`) and return
 * full parsing details alongside the canonical `Construct`.
 */
export function parseSnapGeneDetailed(
  input: Uint8Array | ArrayBuffer,
  filename?: string
): SnapGeneParseDetails {
  const bytes = toUint8Array(input);
  if (bytes.length < 19) {
    throw new Error("Invalid SnapGene file: buffer shorter than 19-byte cookie header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cookieType = bytes[0];
  const cookieLen = view.getUint32(1, false);
  const magic = decodeLatin1(bytes, 5, 13);

  if (cookieType !== 0x09 || cookieLen !== 14 || magic !== SNAPGENE_MAGIC) {
    throw new Error(
      `Invalid SnapGene magic header (type=0x${cookieType.toString(16)}, len=${cookieLen}, magic="${magic}")`
    );
  }

  const cookie: SnapGeneCookie = {
    seqType: view.getUint16(13, false),
    exportVersion: view.getUint16(15, false),
    importVersion: view.getUint16(17, false),
  };

  let sequence = "";
  let moleculeType: MoleculeType =
    cookie.seqType === 2 ? "protein" : cookie.seqType === 3 ? "RNA" : "dsDNA";
  let topology: Topology = "linear";
  const flags: SnapGeneSequenceFlags = {
    circular: false,
    doubleStranded: moleculeType === "dsDNA",
    dam: false,
    dcm: false,
    ecoKI: false,
  };

  let featuresXml: string | undefined;
  let primersXml: string | undefined;
  let oligosXml: string | undefined;
  let notesXml: string | undefined;
  let historyXml: string | undefined;
  let alignmentsXml: string | undefined;

  const preservedPackets: Array<{ packetType: number; payloadBase64: string }> = [];
  const packetTypesSeen: number[] = [0x09];
  let hasSequencePacket = false;

  let pos = 19;
  while (pos + 5 <= bytes.length) {
    const packetType = bytes[pos];
    const payloadLen = view.getUint32(pos + 1, false);
    pos += 5;
    if (payloadLen > bytes.length - pos) {
      throw new Error(
        `Truncated SnapGene packet 0x${packetType.toString(16)}: expected ${payloadLen} bytes, remaining ${bytes.length - pos}`
      );
    }
    const payload = bytes.subarray(pos, pos + payloadLen);
    pos += payloadLen;
    packetTypesSeen.push(packetType);

    switch (packetType) {
      case 0x00: {
        // DNA (or legacy RNA) sequence: [flags: u8][ASCII sequence]
        hasSequencePacket = true;
        if (payload.length >= 1) {
          const prop = payload[0];
          flags.circular = (prop & 0x01) !== 0;
          flags.doubleStranded = (prop & 0x02) !== 0;
          flags.dam = (prop & 0x04) !== 0;
          flags.dcm = (prop & 0x08) !== 0;
          flags.ecoKI = (prop & 0x10) !== 0;
          topology = flags.circular ? "circular" : "linear";
          sequence = decodeLatin1(payload, 1).replace(/\s+/g, "").toUpperCase();
          if (cookie.seqType === 3 || fileExtension(filename) === ".rna" || sequence.includes("U")) {
            moleculeType = "RNA";
          } else {
            moleculeType = flags.doubleStranded ? "dsDNA" : "ssDNA";
          }
        }
        break;
      }
      case 0x01: {
        // Compressed DNA packet (zlib RFC 1950 or [flags: u8][zlib] or raw deflate)
        hasSequencePacket = true;
        if (payload.length >= 2) {
          const isZlibAt = (off: number): boolean =>
            off + 6 <= payload.length &&
            (payload[off] & 0x0f) === 8 &&
            ((payload[off] << 8) + payload[off + 1]) % 31 === 0;

          let prop: number | undefined;
          let seqRawBytes: Uint8Array | undefined;

          try {
            if (isZlibAt(0)) {
              const decompressed = inflateZlib(payload);
              if (decompressed.length >= 1 && decompressed[0] < 0x20) {
                prop = decompressed[0];
                seqRawBytes = decompressed.subarray(1);
              } else {
                seqRawBytes = decompressed;
              }
            } else if (isZlibAt(1)) {
              prop = payload[0];
              seqRawBytes = inflateZlib(payload.subarray(1));
            } else {
              const decompressed = inflateRaw(payload);
              if (decompressed.length >= 1 && decompressed[0] < 0x20) {
                prop = decompressed[0];
                seqRawBytes = decompressed.subarray(1);
              } else {
                seqRawBytes = decompressed;
              }
            }
          } catch {
            // Preserve raw packet verbatim if payload uses an unknown proprietary compression
            preservedPackets.push({
              packetType,
              payloadBase64: bytesToBase64(payload),
            });
          }

          if (seqRawBytes) {
            if (prop !== undefined) {
              flags.circular = (prop & 0x01) !== 0;
              flags.doubleStranded = (prop & 0x02) !== 0;
              flags.dam = (prop & 0x04) !== 0;
              flags.dcm = (prop & 0x08) !== 0;
              flags.ecoKI = (prop & 0x10) !== 0;
              topology = flags.circular ? "circular" : "linear";
            }
            sequence = decodeLatin1(seqRawBytes, 0).replace(/\s+/g, "").toUpperCase();
            if (cookie.seqType === 3 || fileExtension(filename) === ".rna" || sequence.includes("U")) {
              moleculeType = "RNA";
            } else {
              moleculeType = flags.doubleStranded ? "dsDNA" : "ssDNA";
            }
          }
        }
        break;
      }
      case 0x20: {
        // RNA sequence packet
        hasSequencePacket = true;
        if (payload.length >= 1) {
          const prop = payload[0];
          flags.circular = (prop & 0x01) !== 0;
          flags.doubleStranded = (prop & 0x02) !== 0;
          topology = flags.circular ? "circular" : "linear";
          sequence = decodeLatin1(payload, 1).replace(/\s+/g, "").toUpperCase();
          moleculeType = "RNA";
        }
        break;
      }
      case 0x15: {
        // Protein sequence packet
        hasSequencePacket = true;
        if (payload.length >= 1) {
          const prop = payload[0];
          flags.circular = (prop & 0x01) !== 0;
          topology = flags.circular ? "circular" : "linear";
          sequence = decodeLatin1(payload, 1).replace(/\s+/g, "").toUpperCase();
          moleculeType = "protein";
        }
        break;
      }
      case 0x0a:
        featuresXml = decodeUtf8(payload);
        break;
      case 0x05:
        primersXml = decodeUtf8(payload);
        break;
      case 0x06:
        notesXml = decodeUtf8(payload);
        break;
      case 0x07:
        historyXml = decodeUtf8(payload);
        break;
      case 0x11: {
        // Oligos packet: decode primers into construct.primers and do NOT also preserve
        // verbatim once decoded, preventing deleted/edited primers from resurrecting on roundtrip.
        const text = decodeUtf8(payload);
        if (text.includes("<Primer") || text.includes("<Oligo")) {
          oligosXml = text;
        } else {
          preservedPackets.push({
            packetType,
            payloadBase64: bytesToBase64(payload),
          });
        }
        break;
      }
      case 0x10:
      case 0x14: {
        // AlignableSequences / Alignments / CustomDNAColors: parse alignments if present AND preserve verbatim
        const text = decodeUtf8(payload);
        if (text.includes("<AlignableSequences") || text.includes("<Sequence ")) {
          alignmentsXml = text;
        }
        preservedPackets.push({
          packetType,
          payloadBase64: bytesToBase64(payload),
        });
        break;
      }
      default: {
        // Preserve 0x0B History Node blobs and all unknown/auxiliary packets verbatim!
        if (!REGENERATED_PACKETS.has(packetType)) {
          preservedPackets.push({
            packetType,
            payloadBase64: bytesToBase64(payload),
          });
        }
        break;
      }
    }
  }

  if (!hasSequencePacket) {
    throw new Error(
      "Invalid SnapGene file: missing required sequence packet (0x00, 0x01, 0x20, or 0x15)"
    );
  }

  const notes = notesXml ? decodeNotesXml(notesXml) : { tags: [] as string[] };
  const name = notes.customMapLabel || fileStem(filename) || "SnapGene Construct";

  const construct = createBaseConstruct({
    id: notes.uuid || makeSlugId("sg", name),
    name,
    description: notes.description,
    sequence,
    topology,
    moleculeType,
    sourceFormat: "dna",
    createdAt: notes.createdAt,
    updatedAt: notes.updatedAt,
    tags: [...notes.tags],
  });

  construct.metadata.methylation = {
    dam: flags.dam,
    dcm: flags.dcm,
    cpg: false,
  };
  if (flags.ecoKI && !construct.metadata.tags.includes(ECOKI_TAG)) {
    construct.metadata.tags.push(ECOKI_TAG);
  }
  if (notes.confirmedExperimentally) {
    construct.metadata.inventory = {
      ...(construct.metadata.inventory ?? {}),
      sequenceVerified: "verified",
    };
  }
  if (notes.notesText) {
    construct.metadata.customFields = {
      ...(construct.metadata.customFields ?? {}),
      snapgene_comments: notes.notesText,
    };
  }
  if (preservedPackets.length > 0) {
    construct.metadata.preservedSnapGenePackets = preservedPackets;
  }

  if (featuresXml) {
    construct.features = decodeFeaturesXml(
      featuresXml,
      sequence.length,
      topology === "circular"
    );
  }
  if (primersXml) {
    construct.primers = decodePrimersXml(primersXml, sequence.length);
  }
  if (oligosXml) {
    const extraPrimers = decodePrimersXml(oligosXml, sequence.length);
    const seen = new Set(
      construct.primers.map((p) => `${p.name}::${p.sequence}`)
    );
    for (const ep of extraPrimers) {
      const key = `${ep.name}::${ep.sequence}`;
      if (!seen.has(key)) {
        seen.add(key);
        construct.primers.push(ep);
      }
    }
  }
  if (historyXml) {
    construct.history = decodeHistoryTreeXml(historyXml);
  }
  if (alignmentsXml) {
    construct.alignments = decodeAlignmentsXml(alignmentsXml);
  }

  return { construct, cookie, flags, packetTypesSeen };
}

/** Parse a SnapGene binary file (`.dna`, `.rna`, `.prot`, `.ftrs`) into a canonical `Construct`. */
export function parseSnapGene(
  input: Uint8Array | ArrayBuffer,
  filename?: string
): Construct {
  return parseSnapGeneDetailed(input, filename).construct;
}

// ============================================================================
// Main SnapGene Binary Writer
// ============================================================================

function makeTlvPacket(packetType: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  const view = new DataView(out.buffer);
  out[0] = packetType & 0xff;
  view.setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

function encodeFeaturesXml(construct: Construct): string {
  const lines: string[] = ['<Features nextValidID="1">'];
  for (let i = 0; i < construct.features.length; i++) {
    const f = construct.features[i];
    const dir = strandToSnapGeneDir(f.strand);
    const color = resolveColor(f.color, f.type);
    lines.push(
      `  <Feature id="${i}" name="${escapeXml(f.name)}" type="${escapeXml(f.type)}" directionality="${dir}" allowSegmentOverlaps="0">`
    );
    const seqLen = construct.sequence.length;
    const isCircular = construct.topology === "circular";
    for (const seg of f.segments) {
      if (isCircular && seqLen > 0 && seg.start > seg.end && seg.end > 0) {
        lines.push(
          `    <Segment range="${seg.start + 1}-${seqLen}" color="${escapeXml(color)}" type="standard"/>`
        );
        lines.push(
          `    <Segment range="1-${seg.end}" color="${escapeXml(color)}" type="standard"/>`
        );
      } else {
        const start1 = seg.start + 1;
        const end1 = Math.max(start1, seg.end);
        lines.push(
          `    <Segment range="${start1}-${end1}" color="${escapeXml(color)}" type="standard"/>`
        );
      }
    }

    // Emit current f.notes, f.label, and f.translationTable FIRST so stale f.qualifiers
    // never overwrite user edits on roundtrip.
    const emittedKeys = new Set<string>(["_gb_key"]);
    if (f.notes !== undefined) {
      emittedKeys.add("note");
      if (f.notes.length > 0) {
        lines.push(`    <Q name="note"><V text="${escapeXml(f.notes)}"/></Q>`);
      }
    }
    if (f.label !== undefined) {
      emittedKeys.add("label");
      if (f.label.length > 0) {
        lines.push(`    <Q name="label"><V text="${escapeXml(f.label)}"/></Q>`);
      }
    }
    if (f.translationTable !== undefined) {
      emittedKeys.add("transl_table");
      lines.push(
        `    <Q name="transl_table"><V int="${f.translationTable}"/></Q>`
      );
    }
    if (f.qualifiers) {
      for (const [k, vals] of Object.entries(f.qualifiers)) {
        if (k.startsWith("_") || emittedKeys.has(k) || !vals || vals.length === 0) continue;
        emittedKeys.add(k);
        const vTags = vals
          .map((v) => `<V text="${escapeXml(v)}"/>`)
          .join("");
        lines.push(`    <Q name="${escapeXml(k)}">${vTags}</Q>`);
      }
    }

    lines.push("  </Feature>");
  }
  lines.push("</Features>");
  return lines.join("\n");
}

function encodePrimersXml(
  primers: Primer[],
  seqLen = 0,
  circular = false
): string {
  const lines: string[] = ['<Primers>'];
  for (const p of primers) {
    const boundStrand = p.strand === -1 ? "1" : "0";
    const start1 = p.start + 1;
    const isWrapping = circular && seqLen > 0 && p.start > p.end && p.end > 0;
    const end1 = isWrapping ? p.end : Math.max(start1, p.end);
    const annealed =
      p.tailLength && p.tailLength > 0 && p.tailLength < p.sequence.length
        ? p.sequence.slice(p.tailLength)
        : p.sequence;
    const attrs = [
      `name="${escapeXml(p.name)}"`,
      `sequence="${escapeXml(p.sequence)}"`,
      `hybridizedRange="${start1}-${end1}"`,
      p.color ? `color="${escapeXml(p.color)}"` : "",
      p.notes ? `description="${escapeXml(p.notes)}"` : "",
      p.tm !== undefined ? `meltingTemperature="${p.tm.toFixed(1)}"` : "",
    ]
      .filter(Boolean)
      .join(" ");

    lines.push(`  <Primer ${attrs}>`);
    if (isWrapping) {
      lines.push(
        `    <BindingSite location="${start1}-${seqLen}" boundStrand="${boundStrand}" annealedBases="${escapeXml(annealed)}"/>`
      );
      lines.push(
        `    <BindingSite location="1-${p.end}" boundStrand="${boundStrand}"/>`
      );
    } else {
      lines.push(
        `    <BindingSite location="${start1}-${end1}" boundStrand="${boundStrand}" annealedBases="${escapeXml(annealed)}"/>`
      );
    }
    lines.push("  </Primer>");
  }
  lines.push("</Primers>");
  return lines.join("\n");
}

function encodeNotesXml(construct: Construct): string {
  const lines: string[] = ["<Notes>"];
  lines.push(`  <UUID>${escapeXml(construct.id)}</UUID>`);
  lines.push(`  <Type>Synthetic</Type>`);
  lines.push(
    `  <ConfirmedExperimentally>${construct.metadata.inventory?.sequenceVerified === "verified" ? "1" : "0"}</ConfirmedExperimentally>`
  );
  lines.push(`  <Created>${escapeXml(construct.metadata.createdAt)}</Created>`);
  lines.push(`  <LastModified>${escapeXml(construct.metadata.updatedAt)}</LastModified>`);
  lines.push(`  <CustomMapLabel>${escapeXml(construct.name)}</CustomMapLabel>`);
  lines.push(`  <UseCustomMapLabel>1</UseCustomMapLabel>`);
  if (construct.description) {
    lines.push(`  <Description>${escapeXml(construct.description)}</Description>`);
  }
  const sgComments = construct.metadata.customFields?.snapgene_comments;
  if (sgComments) {
    lines.push(`  <Comments>${escapeXml(sgComments)}</Comments>`);
  }
  lines.push("</Notes>");
  return lines.join("\n");
}

function encodeHistoryTreeXml(construct: Construct): string {
  const lines: string[] = ["<HistoryTree>"];
  for (let i = 0; i < construct.history.length; i++) {
    const h = construct.history[i];
    const attrs = [
      `ID="${escapeXml(h.id.replace(/^sg-node-/, ""))}"`,
      `name="${escapeXml(construct.name)}"`,
      `type="${construct.moleculeType === "protein" ? "Protein" : construct.moleculeType === "RNA" ? "RNA" : "DNA"}"`,
      `seqLen="${construct.sequence.length}"`,
      `operation="${escapeXml(h.operation)}"`,
      `timestamp="${escapeXml(h.timestamp)}"`,
      `summary="${escapeXml(h.summary)}"`,
    ].join(" ");
    lines.push(`  <Node ${attrs}>`);
    const parentCount = Math.max(h.parentIds.length, h.parentNames?.length ?? 0);
    for (let pi = 0; pi < parentCount; pi++) {
      const pid = h.parentIds[pi];
      const pname = h.parentNames?.[pi];
      const inpAttrs = [
        pid ? `refID="${escapeXml(pid.replace(/^sg-node-/, ""))}"` : "",
        pname ? `name="${escapeXml(pname)}"` : "",
      ]
        .filter(Boolean)
        .join(" ");
      if (inpAttrs) {
        lines.push(`    <InputSeq ${inpAttrs}/>`);
      }
    }
    if (h.sourceSpans && h.sourceSpans.length > 0) {
      for (const sp of h.sourceSpans) {
        const spanAttrs = [
          `parentId="${escapeXml(sp.parentId)}"`,
          `parentName="${escapeXml(sp.parentName)}"`,
          `parentStart="${sp.parentStart}"`,
          `parentEnd="${sp.parentEnd}"`,
          `childStart="${sp.childStart}"`,
          `childEnd="${sp.childEnd}"`,
          sp.inverted ? 'inverted="1"' : "",
          sp.color ? `color="${escapeXml(sp.color)}"` : "",
        ]
          .filter(Boolean)
          .join(" ");
        lines.push(`    <SourceSpan ${spanAttrs}/>`);
      }
    }
    if (h.enzymesUsed && h.enzymesUsed.length > 0) {
      lines.push("    <Enzymes>");
      for (const e of h.enzymesUsed) {
        lines.push(`      <Enzyme name="${escapeXml(e)}"/>`);
      }
      lines.push("    </Enzymes>");
    }
    if (h.primersUsed && h.primersUsed.length > 0) {
      lines.push("    <Oligos>");
      for (const p of h.primersUsed) {
        lines.push(`      <Oligo name="${escapeXml(p)}"/>`);
      }
      lines.push("    </Oligos>");
    }
    lines.push("  </Node>");
  }
  lines.push("</HistoryTree>");
  return lines.join("\n");
}

/**
 * Serialize a canonical `Construct` into a SnapGene binary file (`.dna`, `.rna`, `.prot`, or `.ftrs`).
 * Re-emits any untouched `metadata.preservedSnapGenePackets` byte-for-byte for lossless roundtrip.
 */
export function writeSnapGene(
  construct: Construct,
  options: SnapGeneWriteOptions = {}
): Uint8Array {
  const inferredFormat =
    options.format ??
    (construct.moleculeType === "protein"
      ? "prot"
      : construct.moleculeType === "RNA"
        ? "rna"
        : "dna");

  if (
    construct.moleculeType === "protein" &&
    (inferredFormat === "dna" || inferredFormat === "rna")
  ) {
    throw new Error(
      `Cannot write protein construct "${construct.name}" as SnapGene .${inferredFormat} format; use format "prot" (.prot) instead.`
    );
  }
  if (construct.moleculeType !== "protein" && inferredFormat === "prot") {
    throw new Error(
      `Cannot write ${construct.moleculeType} construct "${construct.name}" as SnapGene .prot format.`
    );
  }

  const seqType =
    inferredFormat === "prot" ? 2 : inferredFormat === "rna" ? 3 : 1;
  const exportVersion = options.exportVersion ?? 14;
  const importVersion = options.importVersion ?? 4;

  // 1. Cookie packet (0x09, 14 bytes payload -> 19 bytes total)
  const cookiePayload = new Uint8Array(14);
  const magicBytes = encodeUtf8(SNAPGENE_MAGIC);
  cookiePayload.set(magicBytes, 0);
  const cookieView = new DataView(cookiePayload.buffer);
  cookieView.setUint16(8, seqType, false);
  cookieView.setUint16(10, exportVersion, false);
  cookieView.setUint16(12, importVersion, false);

  const packets: Uint8Array[] = [makeTlvPacket(0x09, cookiePayload)];

  // 2. Sequence packet (0x00 DNA, 0x20 RNA, 0x15 Protein)
  const seqBytes = encodeUtf8(construct.sequence.toUpperCase());
  const seqPayload = new Uint8Array(1 + seqBytes.length);
  let flagsByte = 0;
  if (construct.topology === "circular") flagsByte |= 0x01;
  if (construct.moleculeType === "dsDNA") flagsByte |= 0x02;
  if (construct.metadata.methylation.dam) flagsByte |= 0x04;
  if (construct.metadata.methylation.dcm) flagsByte |= 0x08;
  const ecoKI =
    options.ecoKI ?? construct.metadata.tags.includes(ECOKI_TAG);
  if (ecoKI) flagsByte |= 0x10;
  seqPayload[0] = flagsByte;
  seqPayload.set(seqBytes, 1);

  const seqPacketType =
    inferredFormat === "prot" ? 0x15 : inferredFormat === "rna" ? 0x20 : 0x00;
  packets.push(makeTlvPacket(seqPacketType, seqPayload));

  // 3. Features XML (0x0A)
  if (construct.features.length > 0) {
    packets.push(makeTlvPacket(0x0a, encodeUtf8(encodeFeaturesXml(construct))));
  }

  // 4. Primers XML (0x05)
  if (construct.primers.length > 0) {
    packets.push(
      makeTlvPacket(
        0x05,
        encodeUtf8(
          encodePrimersXml(
            construct.primers,
            construct.sequence.length,
            construct.topology === "circular"
          )
        )
      )
    );
  }

  // 5. Notes XML (0x06)
  packets.push(makeTlvPacket(0x06, encodeUtf8(encodeNotesXml(construct))));

  // 6. History Tree XML (0x07)
  if (construct.history.length > 0) {
    packets.push(makeTlvPacket(0x07, encodeUtf8(encodeHistoryTreeXml(construct))));
  }

  // 7. Re-emit preserved unknown/auxiliary packets verbatim for lossless roundtrip
  const preserved = construct.metadata.preservedSnapGenePackets;
  if (preserved && preserved.length > 0) {
    for (const pkt of preserved) {
      if (REGENERATED_PACKETS.has(pkt.packetType)) continue;
      packets.push(makeTlvPacket(pkt.packetType, base64ToBytes(pkt.payloadBase64)));
    }
  }

  return concatBytes(packets);
}

// ============================================================================
// SnapGene Custom Common Features (.ftrs) Codec
// ============================================================================

/**
 * Parse a SnapGene `customCommonFeatures.ftrs` binary file into individual
 * 5'→3' sense feature library entries ready for auto-annotation.
 */
export function parseSnapGeneFtrs(
  input: Uint8Array | ArrayBuffer,
  sourceFile = "customCommonFeatures.ftrs"
): SnapGeneCommonFeature[] {
  const construct = parseSnapGene(input, sourceFile);
  const isProt = construct.moleculeType === "protein";
  const isRna = construct.moleculeType === "RNA";
  const molType: "DNA" | "RNA" | "protein" = isProt ? "protein" : isRna ? "RNA" : "DNA";
  const entries: SnapGeneCommonFeature[] = [];

  for (let i = 0; i < construct.features.length; i++) {
    const f = construct.features[i];
    let slice = "";
    for (const seg of f.segments) {
      slice += construct.sequence.slice(seg.start, seg.end);
    }
    if (!slice) continue;
    // Normalize reverse-strand nucleotide features to 5'->3' sense motif
    const senseSeq =
      !isProt && f.strand === -1 ? reverseComplement(slice, isRna) : slice;

    entries.push({
      id: makeSlugId("sg-ftr", f.name, i),
      name: f.name,
      type: f.type,
      sequence: senseSeq.toUpperCase(),
      moleculeType: molType,
      strand: f.strand,
      color: resolveColor(f.color, f.type),
      ...(f.notes ? { notes: f.notes } : {}),
      ...(f.qualifiers ? { qualifiers: f.qualifiers } : {}),
      sourceFile,
    });
  }

  return entries;
}

/**
 * Serialize a list of custom common features into a valid SnapGene `.ftrs` binary file.
 */
export function writeSnapGeneFtrs(
  entries: Array<{
    name: string;
    type: FeatureType;
    sequence: string;
    strand?: Strand;
    color?: string;
    notes?: string;
    qualifiers?: Record<string, string[]>;
  }>
): Uint8Array {
  let concatSeq = "";
  const features: Feature[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const cleanSeq = entry.sequence.replace(/\s+/g, "").toUpperCase();
    if (!cleanSeq) continue;
    const strand: Strand = entry.strand ?? 1;
    const storedSeq = strand === -1 ? reverseComplement(cleanSeq) : cleanSeq;
    const start = concatSeq.length;
    concatSeq += storedSeq;
    const end = concatSeq.length;

    features.push({
      id: makeSlugId("ftr", entry.name, i),
      name: entry.name,
      type: entry.type,
      segments: [{ start, end }],
      strand,
      color: resolveColor(entry.color, entry.type),
      ...(entry.notes ? { notes: entry.notes } : {}),
      ...(entry.qualifiers ? { qualifiers: entry.qualifiers } : {}),
    });
  }

  const construct = createBaseConstruct({
    id: "snapgene-custom-common-features",
    name: "Custom Common Features",
    sequence: concatSeq,
    topology: "linear",
    moleculeType: "dsDNA",
    sourceFormat: "dna",
  });
  construct.features = features;

  return writeSnapGene(construct, { format: "ftrs" });
}
