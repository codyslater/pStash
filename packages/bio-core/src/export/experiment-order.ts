/**
 * Experiment-to-order planner: turns a list of cloning / PCR / synthesis constructs into a deduplicated,
 * reuse-checked set of IDT and Twist upload files plus PCR, cloning and expected-gel summaries.
 *
 * Pure and deterministic: no file system, no network, no vendor APIs. Every number in the result is computed here
 * by bio-core (cloning engines, thermodynamics, digest and gel simulation, vendor-limit checks).
 */

import { cloneGibsonAssembly } from "../cloning/gibson";
import { cloneGoldenGate } from "../cloning/golden-gate";
import { designMutagenesis, simulatePcr } from "../cloning/pcr-sdm";
import { cloneRestrictionLigation } from "../cloning/restriction-ligation";
import { screenForSynthesis } from "../codon/synthesis-screen";
import { simulateDigest } from "../enzymes/digest";
import { simulateAgaroseGel } from "../enzymes/gel";
import { createBaseConstruct } from "../parsers/utils";
import { scanPrimerBindings } from "../thermodynamics/freezer-scan";
import { designPcrPrimers } from "../thermodynamics/primer-design";
import { analyzeHeteroDimer, analyzeSecondaryStructure } from "../thermodynamics/secondary-structure";
import { calculatePairTa, calculateTm } from "../thermodynamics/tm";
import type { CloningPart } from "../types/cloning";
import type { Construct, Primer } from "../types/construct";
import type { PolymeraseId } from "../types/thermo";
import { exportGelSvg } from "./svg-map";
import {
  type ExperimentConstructSpec,
  type ExperimentOrderSpec,
  type InventoryRecord,
  type ReuseItem,
  type VendorBucket,
  VendorOrderError,
  checkTwistLimits,
  exportIdtEblocksPlateCsv,
  exportIdtGblocksCsv,
  exportIdtOligoOrder,
  exportIdtOpoolsCsv,
  exportTwistClonalManifestTsv,
  exportTwistFasta,
  exportTwistUploadCsv,
  formatTwistLimitsTsv,
  matchInventory,
  normalizeVendorOligoSequence,
  safeCell,
} from "./vendor-orders";

export interface ExperimentResolver {
  /** Resolve a construct by name, id or path. Must throw when the reference is unknown. */
  loadConstruct(ref: string): Construct;
  /** Oligos available in the freezer/vault (also used for the REUSE_CANDIDATE binding scan). */
  oligos?: readonly InventoryRecord[];
  /** Everything else that counts as stock: vault constructs and imported past order sheets. */
  inventory?: readonly InventoryRecord[];
}

export interface PlanExperimentOptions {
  plateThreshold?: number;
  polymerase?: PolymeraseId;
  poolName?: string;
  /** Maximum REUSE_CANDIDATE amplicons reported per PCR template (default 3). */
  maxReuseCandidates?: number;
}

export interface PcrReactionRow {
  constructId: string;
  template: string;
  fwdName: string;
  fwdSeq: string;
  fwdStatus: string;
  revName: string;
  revSeq: string;
  revStatus: string;
  fwdTmC: number;
  revTmC: number;
  taC: number;
  ampliconBp: number | "";
  fwdHairpinDg: number;
  fwdSelfDimerDg: number;
  revHairpinDg: number;
  revSelfDimerDg: number;
  heteroDimerDg: number;
  warnings: string[];
}

export interface CloningSummaryRow {
  constructId: string;
  strategy: string;
  productBp: number | "";
  digestBandsBp: number[];
  qcStatus: string;
  notes: string;
}

export interface ReusedRow {
  status: "HAVE_IT" | "REUSE_CANDIDATE";
  bucket: string;
  name: string;
  aliases: string[];
  matchedName: string;
  matchedSource: string;
  matchedLocation: string;
  matchMode: string;
  usedIn: string[];
}

export interface OrderBlock {
  bucket: VendorBucket;
  vendorFormat: string;
  uniqueItems: number;
  reused: number;
  ordered: number;
  files: string[];
  blocked?: string;
  twistLimits?: { pass: number; flag: number; fail: number };
}

export interface ExperimentPlan {
  ok: boolean;
  constructs: CloningSummaryRow[];
  pcrReactions: PcrReactionRow[];
  reusedItems: ReusedRow[];
  orderBlocks: OrderBlock[];
  /** File name -> text content (vendor sheets, tables, expected gel SVG, order summary). Only non-empty buckets. */
  files: Record<string, string>;
  /** Constructs produced by the plan, by id (in-memory; not saved anywhere). */
  products: Record<string, Construct>;
  warnings: string[];
  problems: string[];
}

interface Candidate {
  bucket: VendorBucket;
  name: string;
  sequence: string;
  kind: "oligo" | "fragment";
  scale?: "25nm" | "100nm" | "250nm" | "1um";
  purification?: "STD" | "PAGE" | "HPLC";
  vector?: string;
  insertionSite?: string;
  usedIn: string[];
}

const tsvCell = (v: unknown): string => safeCell(String(v ?? "").replace(/[\t\r\n]+/g, " "));
const tsv = (rows: unknown[][]): string => `${rows.map((r) => r.map(tsvCell).join("\t")).join("\n")}\n`;
const num = (x: number | undefined, dp = 2): string => (x === undefined || Number.isNaN(x) ? "" : String(Math.round(x * 10 ** dp) / 10 ** dp));
const looksLikeSequence = (s: string): boolean => /^[ACGTNacgtn\s]{20,}$/.test(s);
/**
 * Parse a construct reference with an optional slice and strand: `name`, `name:400-2200`, `name:400-2200:rc`, `name:rc`.
 * Coordinates are passed to the cloning engines unchanged (same convention as `pstash clone`).
 */
export function parsePartRef(ref: string): { name: string; start?: number; end?: number; reverseComplement: boolean } {
  let rest = ref.trim();
  let reverseComplement = false;
  let start: number | undefined;
  let end: number | undefined;
  for (let pass = 0; pass < 2; pass++) {
    if (!reverseComplement && /:rc$/i.test(rest)) {
      reverseComplement = true;
      rest = rest.slice(0, -3);
      continue;
    }
    const m = /^(.*):(\d+)-(\d+)$/.exec(rest);
    if (start === undefined && m && m[1].length > 1) {
      rest = m[1];
      start = Number.parseInt(m[2], 10);
      end = Number.parseInt(m[3], 10);
      continue;
    }
    break;
  }
  return { name: rest, start, end, reverseComplement };
}
const cleanSeq = (s: string): string => s.replace(/\s+/g, "").toUpperCase();

/** Default routing of a synthesized double-stranded item by length. */
export function defaultFragmentBucket(length: number): VendorBucket {
  if (length >= 300) return length <= 5000 ? "twist_gene_fragments" : "twist_clonal_genes";
  return "idt_gblocks";
}

export function planExperimentOrders(
  spec: ExperimentOrderSpec,
  resolver: ExperimentResolver,
  options: PlanExperimentOptions = {},
): ExperimentPlan {
  const plateThreshold = options.plateThreshold ?? spec.defaults?.plateThreshold ?? 24;
  const polymerase: PolymeraseId = options.polymerase ?? spec.defaults?.polymerase ?? "q5";
  const poolName = options.poolName ?? spec.defaults?.poolName ?? "pool1";
  const maxReuse = options.maxReuseCandidates ?? 3;
  const thermo = { polymerase };

  const products = new Map<string, Construct>();
  const problems: string[] = [];
  const warnings: string[] = [];
  const candidates: Candidate[] = [];
  const cloning: CloningSummaryRow[] = [];
  const pcrDraft: Array<Omit<PcrReactionRow, "fwdStatus" | "revStatus">> = [];
  const reuseCandidateRows: ReusedRow[] = [];
  const gelLanes: Array<{ label: string; construct: Construct; enzymes: string[] }> = [];

  const getConstruct = (ref: string): Construct => products.get(ref) ?? resolver.loadConstruct(ref);
  const resolvePart = (ref: string, label: string): CloningPart & { synthesized: boolean } => {
    if (looksLikeSequence(ref)) {
      return { construct: createBaseConstruct({ name: label, sequence: ref, topology: "linear" }), synthesized: true };
    }
    const { name, start, end, reverseComplement } = parsePartRef(ref);
    return { construct: getConstruct(name), start, end, reverseComplement, synthesized: false };
  };
  const wholeConstruct = (ref: string): Construct => {
    const { name, start, reverseComplement } = parsePartRef(ref);
    if (start !== undefined || reverseComplement) throw new Error(`a slice (${ref}) is only supported for insert parts, not for a vector or template`);
    return getConstruct(name);
  };
  const splitInserts = (v: string | undefined): string[] => (v ?? "").split("|").map((x) => x.trim()).filter(Boolean);
  const addOligo = (name: string, sequence: string, usedIn: string, extra: Partial<Candidate> = {}): void => {
    candidates.push({ bucket: "idt_oligos", name, sequence, kind: "oligo", usedIn: [usedIn], ...extra });
  };
  const addFragment = (c: ExperimentConstructSpec, name: string, sequence: string): void => {
    const seq = cleanSeq(sequence);
    candidates.push({ bucket: c.vendor ?? defaultFragmentBucket(seq.length), name, sequence: seq, kind: "fragment", vector: c.vector, insertionSite: c.insertionSite, usedIn: [c.id] });
  };

  const pairQc = (c: ExperimentConstructSpec, template: string, fwdName: string, fwd: string, revName: string, rev: string, productBp: number | ""): void => {
    const fTm = calculateTm(fwd, thermo);
    const rTm = calculateTm(rev, thermo);
    const ta = calculatePairTa(fwd, rev, thermo);
    const fSs = analyzeSecondaryStructure(fwd, thermo);
    const rSs = analyzeSecondaryStructure(rev, thermo);
    const het = analyzeHeteroDimer(fwd, rev, thermo);
    pcrDraft.push({
      constructId: c.id, template, fwdName, fwdSeq: fwd, revName, revSeq: rev,
      fwdTmC: fTm.tm, revTmC: rTm.tm, taC: ta.recommendedTa, ampliconBp: productBp,
      fwdHairpinDg: fSs.hairpin.deltaG, fwdSelfDimerDg: fSs.selfDimer.deltaG,
      revHairpinDg: rSs.hairpin.deltaG, revSelfDimerDg: rSs.selfDimer.deltaG, heteroDimerDg: het.deltaG,
      warnings: ta.warnings,
    });
  };

  for (const c of spec.constructs) {
    const row: CloningSummaryRow = { constructId: c.id, strategy: c.strategy, productBp: "", digestBandsBp: [], qcStatus: "OK", notes: c.notes ?? "" };
    try {
      let product: Construct | undefined;
      const need = (v: string | undefined, what: string): string => {
        if (!v) throw new Error(`${c.strategy} requires ${what}`);
        return v;
      };

      if (c.strategy === "restriction_swap") {
        const vector = wholeConstruct(need(c.backbone, "a backbone"));
        const ref = need(c.insert, "an insert");
        const part = resolvePart(ref, c.insertName ?? `${c.id}_insert`);
        const r = cloneRestrictionLigation({
          vector, inserts: [{ construct: part.construct, start: part.start, end: part.end, reverseComplement: part.reverseComplement }], vectorEnzymes: need(c.enzymes?.join(","), "enzymes").split(","),
          insertEnzymes: c.insertEnzymes ?? c.enzymes, productName: c.id,
        });
        product = r.construct;
        if (part.synthesized) addFragment(c, c.insertName ?? `${c.id}_insert`, part.construct.sequence);
        if (r.warnings.length) row.qcStatus = `WARN(${r.warnings.length})`;
      } else if (c.strategy === "gibson" || c.strategy === "golden_gate") {
        const backbone = resolvePart(need(c.backbone, "a backbone"), `${c.id}_backbone`);
        const insNames = (c.insertName ?? "").split("|").map((x) => x.trim());
        const insName = (i: number): string => insNames[i] || `${c.id}_insert${i + 1}`;
        const ins = splitInserts(need(c.insert, "at least one insert")).map((x, i) => resolvePart(x, insName(i)));
        const parts: CloningPart[] = [backbone, ...ins].map(({ synthesized: _s, ...part }) => part);
        const r =
          c.strategy === "gibson"
            ? cloneGibsonAssembly({ parts, overlapLength: 25, targetOverlapTm: 52, outputTopology: "circular", thermo, productName: c.id })
            : cloneGoldenGate({
                backbone: parts[0], inserts: parts.slice(1), enzyme: (c.enzymes?.[0] as "BsaI") ?? "BsaI", autoDomesticate: true,
                organism: "ecoli", thermo, productName: c.id,
              });
        product = r.construct;
        for (const p of r.primerOrders) addOligo(p.name, p.sequence, c.id, { scale: p.scale, purification: p.purification });
        ins.forEach((p, i) => p.synthesized && c.vendor && addFragment(c, insName(i), p.construct.sequence));
        // every designed part primer pair goes on the PCR sheet, with the same thermodynamic QC as any other reaction
        const byName = new Map(r.primerOrders.map((o) => [o.name, o]));
        for (const f of r.primers.filter((x) => x.strand === 1)) {
          const stem = f.name.replace(/_F$/, "");
          const rv = r.primers.find((x) => x.strand === -1 && x.name === `${stem}_R`);
          if (!rv || !byName.has(f.name) || !byName.has(rv.name)) continue;
          const span = rv.end - f.start + (f.tailLength ?? 0) + (rv.tailLength ?? 0);
          pairQc(c, stem.replace(/_(Gib|BsaI|BsmBI|BbsI|Esp3I|SapI|PaqCI)$/, ""), f.name, f.sequence, rv.name, rv.sequence, span > 0 ? span : "");
        }
        if (r.warnings.length) row.qcStatus = `WARN(${r.warnings.length})`;
      } else if (c.strategy === "pcr_amplicon") {
        const template = wholeConstruct(need(c.backbone, "a template"));
        let fwd = c.fwdPrimer ? normalizeVendorOligoSequence(c.fwdPrimer) : "";
        let rev = c.revPrimer ? normalizeVendorOligoSequence(c.revPrimer) : "";
        if ((fwd && !rev) || (!fwd && rev)) throw new Error("provide both fwd_primer and rev_primer, or neither (to auto-design from cds_feature)");
        if (!fwd && /^\d+\s*-\s*\d+$/.test((c.insert ?? "").trim())) {
          const [rs, re] = (c.insert as string).split("-").map((x) => Number.parseInt(x, 10));
          if (!(re > rs) || re > template.sequence.length) throw new Error(`target range ${c.insert} must satisfy start < end <= ${template.sequence.length}`);
          const pairs = designPcrPrimers(template, rs, re, { thermo, maxPairs: 1 });
          if (pairs.length === 0) throw new Error(`could not design a primer pair for range ${c.insert}`);
          fwd = pairs[0].forward.sequence;
          rev = pairs[0].reverse.sequence;
        } else if (!fwd) {
          const feat = template.features.find((f) => f.name.toLowerCase() === (c.cdsFeature ?? "").toLowerCase());
          if (!feat || feat.segments.length === 0) throw new Error(`no primers given and feature "${c.cdsFeature ?? ""}" not found on "${template.name}"`);
          const pairs = designPcrPrimers(template, feat.segments[0].start, feat.segments[feat.segments.length - 1].end, { thermo, maxPairs: 1 });
          if (pairs.length === 0) throw new Error(`could not design a primer pair for feature "${feat.name}"`);
          fwd = pairs[0].forward.sequence;
          rev = pairs[0].reverse.sequence;
        }
        const sim = simulatePcr(template, fwd, rev, { thermo, productName: c.id });
        product = sim.construct;
        const fName = c.fwdName ?? `${c.id}_F`;
        const rName = c.revName ?? `${c.id}_R`;
        addOligo(fName, fwd, c.id);
        addOligo(rName, rev, c.id);
        pairQc(c, template.name, fName, fwd, rName, rev, sim.ampliconLength);
        if (sim.warnings.length) row.qcStatus = `WARN(${sim.warnings.length})`;
        // freezer oligos that could amplify the same template
        const freezer: Primer[] = (resolver.oligos ?? []).flatMap((o, i) => {
          try {
            return [{ id: `fz${i}`, name: o.name, sequence: normalizeVendorOligoSequence(o.sequence).replace(/\/[^/]+\/|\*/g, ""), start: 0, end: 0, strand: 1 as const }];
          } catch {
            return [];
          }
        });
        if (freezer.length) {
          const scan = scanPrimerBindings(template, freezer, { polymerase });
          for (const a of scan.amplicons.slice(0, maxReuse)) {
            reuseCandidateRows.push({
              status: "REUSE_CANDIDATE", bucket: "idt_oligos", name: `${a.forward.oligoName} + ${a.reverse.oligoName}`, aliases: [],
              matchedName: `amplicon ${a.ampliconLength} bp, Ta ${num(a.taC, 1)} C on ${template.name}`,
              matchedSource: "freezer scan", matchedLocation: "", matchMode: "binding_scan", usedIn: [c.id],
            });
          }
        }
      } else if (c.strategy === "sdm") {
        const template = wholeConstruct(need(c.backbone, "a template"));
        const r = designMutagenesis(template, {
          mode: "codon_change", cdsFeatureName: need(c.cdsFeature, "cds_feature"), aaMutation: need(c.mutation, "a mutation (e.g. Y66H)"),
          strategy: "q5_back_to_back", organism: "ecoli", thermo, productName: c.id,
        });
        product = r.construct;
        for (const p of r.primerOrders) addOligo(p.name, p.sequence, c.id, { scale: p.scale, purification: p.purification });
        if (r.primerOrders.length >= 2) pairQc(c, template.name, r.primerOrders[0].name, r.primerOrders[0].sequence, r.primerOrders[1].name, r.primerOrders[1].sequence, "");
        if (r.warnings.length) row.qcStatus = `WARN(${r.warnings.length})`;
      } else if (c.strategy === "direct_fragment" || c.strategy === "clonal_gene") {
        const part = resolvePart(need(c.insert ?? c.backbone, "an insert sequence"), c.id);
        const seq = cleanSeq(part.construct.sequence);
        const screen = screenForSynthesis(seq);
        row.productBp = seq.length;
        if (String(screen.tier) !== "standard") row.qcStatus = `WARN(synthesis tier ${screen.tier})`;
        candidates.push({
          bucket: c.vendor ?? (c.strategy === "clonal_gene" ? "twist_clonal_genes" : defaultFragmentBucket(seq.length)),
          name: c.id, sequence: seq, kind: "fragment", vector: c.vector, insertionSite: c.insertionSite, usedIn: [c.id],
        });
        product = createBaseConstruct({ name: c.id, sequence: seq, topology: "linear" });
      }

      if (product) {
        products.set(c.id, product);
        row.productBp = product.sequence.length;
        if (c.verifyEnzymes && c.verifyEnzymes.length > 0) {
          const frags = simulateDigest(product, c.verifyEnzymes);
          row.digestBandsBp = frags.map((f) => f.length).sort((a, b) => b - a);
          gelLanes.push({ label: `${c.id} ${c.verifyEnzymes.join("+")}`, construct: product, enzymes: c.verifyEnzymes });
        }
      }
    } catch (e) {
      row.qcStatus = `ERROR: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 240)}`;
      problems.push(`${c.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    cloning.push(row);
  }

  // ---- reuse check ----
  const inventory: InventoryRecord[] = [...(resolver.oligos ?? []), ...(resolver.inventory ?? [])];
  const matched: ReuseItem[] = [];
  const bucketOf = new Map<ReuseItem, VendorBucket>();
  const byBucket = new Map<VendorBucket, Candidate[]>();
  for (const cand of candidates) {
    const arr = byBucket.get(cand.bucket) ?? [];
    arr.push(cand);
    byBucket.set(cand.bucket, arr);
  }
  const statusBySeq = new Map<string, "HAVE_IT" | "ORDER">();
  const reused: ReusedRow[] = [];
  const orderBlocks: OrderBlock[] = [];
  const files: Record<string, string> = {};
  const bucketOrder: VendorBucket[] = ["idt_oligos", "idt_opools", "idt_gblocks", "idt_eblocks", "twist_gene_fragments", "twist_clonal_genes"];

  for (const bucket of bucketOrder) {
    const items = byBucket.get(bucket);
    if (!items?.length) continue;
    const reuse = matchInventory(items.map((i) => ({ name: i.name, sequence: i.sequence, kind: i.kind, usedIn: i.usedIn })), inventory);
    for (const m of reuse) {
      matched.push(m);
      bucketOf.set(m, bucket);
      statusBySeq.set(m.sequence, m.status);
      if (m.status === "HAVE_IT") {
        reused.push({
          status: "HAVE_IT", bucket, name: m.name, aliases: m.aliases, matchedName: m.matchedName ?? "", matchedSource: m.matchedSource ?? "",
          matchedLocation: m.matchedLocation ?? "", matchMode: m.matchMode ?? "", usedIn: m.usedIn,
        });
      }
    }
    const toOrder = reuse.filter((m) => m.status === "ORDER");
    const byName = new Map(items.map((i) => [i.name, i]));
    const entries = toOrder.map((m) => {
      const src = byName.get(m.name);
      return { name: m.name, sequence: m.sequence, scale: src?.scale, purification: src?.purification, vector: src?.vector, insertionSite: src?.insertionSite, usedIn: m.usedIn };
    });
    const block: OrderBlock = { bucket, vendorFormat: "", uniqueItems: reuse.length, reused: reuse.length - toOrder.length, ordered: toOrder.length, files: [] };
    try {
      if (entries.length > 0) {
        if (bucket === "idt_oligos") {
          if (entries.length >= plateThreshold) {
            block.vendorFormat = "idt_plate";
            files["idt_oligo_plate.csv"] = exportIdtOligoOrder(entries, "idt_plate");
            block.files.push("idt_oligo_plate.csv");
          } else {
            block.vendorFormat = "idt_bulk_csv";
            files["idt_oligos.csv"] = exportIdtOligoOrder(entries, "idt_bulk_csv");
            files["idt_oligos.tsv"] = exportIdtOligoOrder(entries, "idt_bulk_tsv");
            block.files.push("idt_oligos.csv", "idt_oligos.tsv");
          }
        } else if (bucket === "idt_opools") {
          block.vendorFormat = "idt_opools_csv";
          const pool = exportIdtOpoolsCsv(entries, poolName);
          files["idt_opools.csv"] = pool.csv;
          files["idt_opools_key.tsv"] = pool.keyTsv;
          block.files.push("idt_opools.csv", "idt_opools_key.tsv");
        } else if (bucket === "idt_gblocks") {
          block.vendorFormat = "idt_gblocks_csv";
          files["idt_gblocks.csv"] = exportIdtGblocksCsv(entries);
          block.files.push("idt_gblocks.csv");
        } else if (bucket === "idt_eblocks") {
          block.vendorFormat = "idt_eblocks_plate";
          files["idt_eblocks_plate.csv"] = exportIdtEblocksPlateCsv(entries);
          block.files.push("idt_eblocks_plate.csv");
        } else {
          const kind = bucket === "twist_clonal_genes" ? "clonal_gene" : "gene_fragment";
          const base = bucket === "twist_clonal_genes" ? "twist_clonal_genes" : "twist_gene_fragments";
          block.vendorFormat = `${base}_csv`;
          files[`${base}.csv`] = exportTwistUploadCsv(entries, kind);
          files[`${base}.fasta`] = exportTwistFasta(entries, kind);
          const reports = entries.map((e) => checkTwistLimits(e.name, e.sequence, kind));
          block.twistLimits = { pass: reports.filter((r) => r.overall === "PASS").length, flag: reports.filter((r) => r.overall === "FLAG").length, fail: reports.filter((r) => r.overall === "FAIL").length };
          if (kind === "clonal_gene") files["twist_clonal_manifest.tsv"] = exportTwistClonalManifestTsv(entries);
          else files["twist_limits_check.tsv"] = formatTwistLimitsTsv(reports);
          block.files.push(`${base}.csv`, `${base}.fasta`, kind === "clonal_gene" ? "twist_clonal_manifest.tsv" : "twist_limits_check.tsv");
          for (const r of reports) if (r.overall !== "PASS") warnings.push(`${r.name}: Twist published-limits ${r.overall}`);
        }
      }
    } catch (e) {
      const msg = e instanceof VendorOrderError ? e.message : e instanceof Error ? e.message : String(e);
      block.blocked = msg;
      block.files = [];
      for (const k of Object.keys(files)) if (block.vendorFormat && k.startsWith(block.vendorFormat.replace(/_csv$|_plate$/, "").replace("idt_bulk", "idt_oligos"))) delete files[k];
      problems.push(`${bucket}: ${msg.replace(/\n/g, " ")}`);
      for (const i of items) for (const u of i.usedIn) {
        const r = cloning.find((x) => x.constructId === u);
        if (r && !r.qcStatus.startsWith("ERROR")) r.qcStatus = `BLOCKED(${bucket}: vendor limits)`;
      }
    }
    orderBlocks.push(block);
  }
  reused.push(...reuseCandidateRows);

  const pcrReactions: PcrReactionRow[] = pcrDraft.map((p) => ({
    ...p,
    fwdStatus: statusBySeq.get(normalizeVendorOligoSequence(p.fwdSeq)) ?? "NOT_ORDERED",
    revStatus: statusBySeq.get(normalizeVendorOligoSequence(p.revSeq)) ?? "NOT_ORDERED",
  }));

  files["reused_items.tsv"] = tsv([
    ["status", "bucket", "name", "aliases", "matched_name", "matched_source", "matched_location", "match_mode", "used_in"],
    ...reused.map((r) => [r.status, r.bucket, r.name, r.aliases.join(";"), r.matchedName, r.matchedSource, r.matchedLocation, r.matchMode, r.usedIn.join(";")]),
  ]);
  files["pcr_reactions.tsv"] = tsv([
    ["construct_id", "template", "fwd_primer", "fwd_status", "rev_primer", "rev_status", "fwd_tm_c", "rev_tm_c", "ta_c", "amplicon_bp", "fwd_hairpin_dg", "fwd_self_dimer_dg", "rev_hairpin_dg", "rev_self_dimer_dg", "hetero_dimer_dg", "warnings"],
    ...pcrReactions.map((p) => [p.constructId, p.template, p.fwdName, p.fwdStatus, p.revName, p.revStatus, num(p.fwdTmC), num(p.revTmC), num(p.taC, 1), p.ampliconBp, num(p.fwdHairpinDg), num(p.fwdSelfDimerDg), num(p.revHairpinDg), num(p.revSelfDimerDg), num(p.heteroDimerDg), p.warnings.join(" | ")]),
  ]);
  files["cloning_summary.tsv"] = tsv([
    ["construct_id", "strategy", "product_bp", "digest_bands_bp", "qc_status", "notes"],
    ...cloning.map((r) => [r.constructId, r.strategy, r.productBp, r.digestBandsBp.join(","), r.qcStatus, r.notes]),
  ]);

  // ---- expected gel(s) ----
  for (let i = 0; i < gelLanes.length; i += 12) {
    const chunk = gelLanes.slice(i, i + 12);
    const sim = simulateAgaroseGel(chunk.map((l) => ({ label: l.label, kind: "digest" as const, construct: l.construct, enzymes: l.enzymes })));
    files[i === 0 ? "expected_gel.svg" : `expected_gel_${i / 12 + 1}.svg`] = exportGelSvg(sim, { theme: "light", title: "Expected digest gel (simulated)", width: Math.max(660, 140 + (chunk.length + 1) * 145) });
  }

  // ---- summary ----
  const md: string[] = ["# Order plan", "", "> Every number below is computed by pStash from the sequences supplied. A calculation is not a bench result: confirm against a construct you already trust before relying on it.", ""];
  md.push("## Constructs", "", "| construct | strategy | product (bp) | expected digest bands (bp) | QC |", "|---|---|---|---|---|");
  for (const r of cloning) md.push(`| ${r.constructId} | ${r.strategy} | ${r.productBp} | ${r.digestBandsBp.join(", ")} | ${r.qcStatus} |`);
  if (pcrReactions.length) {
    md.push("", "## PCR reactions", "", "| construct | fwd Tm | rev Tm | Ta | amplicon (bp) | hetero-dimer dG | fwd / rev |", "|---|---|---|---|---|---|---|");
    for (const p of pcrReactions) md.push(`| ${p.constructId} | ${num(p.fwdTmC, 1)} | ${num(p.revTmC, 1)} | ${num(p.taC, 1)} | ${p.ampliconBp} | ${num(p.heteroDimerDg)} | ${p.fwdStatus} / ${p.revStatus} |`);
  }
  md.push("", "## Orders", "");
  for (const b of orderBlocks) {
    md.push(b.blocked
      ? `- **${b.bucket}**: BLOCKED by a vendor rule: ${b.blocked.replace(/\s+/g, " ").slice(0, 300)}`
      : `- **${b.bucket}** (${b.vendorFormat || "nothing to order"}): ${b.uniqueItems} unique item(s), ${b.reused} already in stock, ${b.ordered} to order${b.twistLimits ? `; Twist limits PASS ${b.twistLimits.pass} / FLAG ${b.twistLimits.flag} / FAIL ${b.twistLimits.fail}` : ""}${b.files.length ? `; files: ${b.files.join(", ")}` : ""}`);
  }
  if (reuseCandidateRows.length) md.push("", `${reuseCandidateRows.length} freezer oligo pair(s) could already amplify a template (REUSE_CANDIDATE, see reused_items.tsv).`);
  if (warnings.length) md.push("", "## Warnings", "", ...warnings.map((w) => `- ${w}`));
  if (problems.length) md.push("", "## Problems (nothing invalid was written)", "", ...problems.map((p) => `- ${p}`));
  md.push("", "## Manual steps remaining before ordering", "",
    "- [ ] Upload each vendor file in the vendor's own portal and read the portal's validation result; pStash does not contact vendors.",
    "- [ ] Confirm every HAVE_IT and REUSE_CANDIDATE item exists at the listed location and is the right sequence.",
    "- [ ] Review every WARN, FLAG and BLOCKED line above.",
    "- [ ] Scale and purification are defaults (25 nmol/100 nmol, standard desalting): confirm for your application.", "");
  files["order_summary.md"] = md.join("\n");

  return {
    ok: problems.length === 0, constructs: cloning, pcrReactions, reusedItems: reused, orderBlocks, files,
    products: Object.fromEntries(products), warnings, problems,
  };
}
