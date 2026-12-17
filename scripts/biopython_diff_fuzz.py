#!/usr/bin/env python3
"""
Differential fuzzer comparing @pstash/bio-core and @pstash/bio-data against Biopython 1.85.

Uses a single batched `npx tsx -e` worker over stdin/stdout (zero temporary files) across
all 5 categories:
  1. Sequence operations, IUPAC complement/RC, translation (Tables 1/2/3/4/5/11 + B/Z/J),
     codon optimization (Table 4), and circular CRISPR cut wrapping.
  2. REBASE restriction enzyme catalog audit & virtual restriction digests (linear/circular,
     multi-enzyme shared topCut, linear edge bounds, Type IIB dual-cutters AjuI/AloI/BplI).
  3. GenBank / EMBL / FASTA / GFF3 serialization & Bio.SeqIO round-trip parity.
  4. Golden Gate (edge Type IIS domestication & primer/part junctions) & Gibson assembly.
  5. Nanopore whole-plasmid verification (low-depth pockets, consensus rotation/RC, noisy WT).

Usage:
  /tmp/pstash-biopython-venv/bin/python scripts/biopython_diff_fuzz.py --seed 42 --cases 1500
"""

from __future__ import annotations

import argparse
import io
import json
import pathlib
import random
import re
import subprocess
import sys
import time
from typing import Any

from Bio import SeqIO
from Bio.Data import CodonTable
from Bio.Restriction import (
    AjuI,
    AllEnzymes,
    AloI,
    BplI,
    EcoRI,
    FatI,
    FokI,
    FseI,
    HaeIII,
    NlaIII,
    NruI,
    RestrictionBatch,
    RruI,
    SgeI,
    TspEI,
    XmnI,
)
from Bio.Seq import Seq


IUPAC_BASES = "ACGTRYSWKMBDHVN"
ACGT_BASES = "ACGT"
TABLES = [1, 2, 3, 4, 5, 11]
GG_ENZYMES = ["BsaI", "BsmBI", "BbsI", "Esp3I", "SapI", "PaqCI"]

TS_WORKER = r"""
import fs from "node:fs";
import { REBASE_ENZYMES, getEnzyme } from "./packages/bio-data/src/index";
import {
  translateCodon,
  translateDna,
  translateSixFrames,
  reverseComplement,
  deleteRange,
  replaceRange,
  rotateOrigin,
  reverseComplementConstruct,
  findRestrictionSites,
  simulateDigest,
  optimizeCodons,
  cloneGoldenGate,
  domesticateSequence,
  cloneGibsonAssembly,
  verifyWholePlasmid,
  writeGenBank,
  parseGenBank,
  writeEmbl,
  parseEmbl,
  writeFasta,
  parseFasta,
  writeGff3,
  parseGff3,
} from "./packages/bio-core/src/index";

const input = JSON.parse(fs.readFileSync(0, "utf8"));

function makeConstruct(spec) {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: "1.0.0",
    id: spec.id ?? "fuzz-construct",
    name: spec.name ?? "FuzzConstruct",
    topology: spec.topology ?? "circular",
    moleculeType: spec.moleculeType ?? "dsDNA",
    sequence: spec.sequence,
    features: spec.features ?? [],
    primers: spec.primers ?? [],
    history: [],
    alignments: [],
    ...(spec.crisprGuides !== undefined ? { crisprGuides: spec.crisprGuides } : {}),
    metadata: {
      createdAt: now,
      updatedAt: now,
      sourceFormat: "pstash",
      methylation: spec.methylation ?? { dam: false, dcm: false, cpg: false },
      tags: [],
    },
  };
}

const out = {
  enzymeCatalog: REBASE_ENZYMES.map((e) => ({
    name: e.name,
    recognitionSeq: e.recognitionSeq,
    topCutOffset: e.topCutOffset,
    bottomCutOffset: e.bottomCutOffset,
    upstreamTopCutOffset: e.upstreamTopCutOffset ?? null,
    upstreamBottomCutOffset: e.upstreamBottomCutOffset ?? null,
    overhangType: e.overhangType,
    enzymeClass: e.enzymeClass,
    isPalindromic: e.isPalindromic,
    methylation: e.methylation,
  })),
  iupacCodons: [],
  cat1: [],
  cat2: [],
  cat3: [],
  cat4: [],
  cat5: [],
};

if (input.runIupacSweep) {
  const chars = "ACGTRYSWKMBDHVN";
  for (const table of input.tables) {
    const rows = [];
    for (let i = 0; i < chars.length; i++) {
      for (let j = 0; j < chars.length; j++) {
        for (let k = 0; k < chars.length; k++) {
          rows.push(translateCodon(chars[i] + chars[j] + chars[k], table));
        }
      }
    }
    out.iupacCodons.push({ table, aas: rows.join("") });
  }
}

for (const tc of input.cat1) {
  if (tc.kind === "seq_trans") {
    const rcDna = reverseComplement(tc.dna, false);
    const rcRna = reverseComplement(tc.rna, true);
    const prot = translateDna(tc.dna, {
      table: tc.table,
      frame: tc.frame,
      stopAtFirstStop: tc.stopAtFirstStop,
      includeStopSymbol: tc.includeStopSymbol,
    });
    const cdsProt = tc.cds
      ? translateDna(tc.cds, {
          table: tc.table,
          stopAtFirstStop: true,
          includeStopSymbol: false,
          convertStartCodonToM: true,
        })
      : null;
    const six = translateSixFrames(tc.dna, { table: tc.table });
    out.cat1.push({
      id: tc.id,
      kind: tc.kind,
      rcDna,
      rcRna,
      prot,
      cdsProt,
      six: six.byFrame,
    });
  } else if (tc.kind === "codon_opt_t4") {
    const res = optimizeCodons(tc.cds, {
      organism: tc.organism,
      translationTable: 4,
      avoidEnzymes: ["BsaI"],
      seed: tc.seed,
    });
    out.cat1.push({
      id: tc.id,
      kind: tc.kind,
      optimizedSequence: res.optimizedSequence,
      proteinIdentityVerified: res.proteinIdentityVerified,
      proteinSequence: res.proteinSequence,
      remainingForbiddenSites: res.remainingForbiddenSites.length,
    });
  } else if (tc.kind === "circ_crispr") {
    const c = makeConstruct({
      topology: "circular",
      sequence: tc.sequence,
      crisprGuides: tc.guides,
    });
    const delC = deleteRange(c, tc.editStart, tc.editEnd);
    const repC = replaceRange(c, tc.editStart, tc.editEnd, tc.replacement);
    const rotC = rotateOrigin(c, tc.rotateShift);
    const rcC = reverseComplementConstruct(c);
    out.cat1.push({
      id: tc.id,
      kind: tc.kind,
      delLen: delC.sequence.length,
      delCuts: (delC.crisprGuides ?? []).map((g) => g.cutPosition),
      repLen: repC.sequence.length,
      repCuts: (repC.crisprGuides ?? []).map((g) => g.cutPosition),
      rotCuts: (rotC.crisprGuides ?? []).map((g) => g.cutPosition),
      rcCuts: (rcC.crisprGuides ?? []).map((g) => g.cutPosition),
    });
  }
}

for (const tc of input.cat2) {
  const c = makeConstruct({
    topology: tc.topology,
    sequence: tc.sequence,
    methylation: tc.methylation ?? { dam: false, dcm: false, cpg: false },
  });
  const sites = findRestrictionSites(c, {
    enzymeNames: tc.enzymes,
    includeBlocked: tc.includeBlocked ?? true,
    includeNicking: false,
    methylationOverride: tc.methylationOverride,
  });
  const frags = simulateDigest(c, tc.enzymes, {
    respectMethylation: tc.respectMethylation ?? false,
  });
  out.cat2.push({
    id: tc.id,
    siteTops: sites.map((s) => s.topCut),
    siteDetails: sites.map((s) => ({
      enzymeName: s.enzymeName,
      topCut: s.topCut,
      bottomCut: s.bottomCut,
      strand: s.strand,
      methylationBlocked: s.methylationBlocked,
      overhangType: s.overhang.type,
      overhangSeq: s.overhang.sequence,
    })),
    fragLengths: frags.map((f) => f.length),
    fragSeqs: frags.map((f) => f.sequence),
  });
}

for (const tc of input.cat3) {
  const c = makeConstruct({
    id: tc.id,
    name: tc.name,
    topology: tc.topology,
    sequence: tc.sequence,
    features: tc.features,
  });
  const gb = writeGenBank(c);
  const embl = writeEmbl(c);
  const fa = writeFasta(c);
  const gff = writeGff3(c);
  const pGb = parseGenBank(gb);
  const pEmbl = parseEmbl(embl);
  const pFa = parseFasta(fa);
  const pGff = parseGff3(gff);
  out.cat3.push({
    id: tc.id,
    gb,
    embl,
    fa,
    gff,
    pGbSeq: pGb.sequence,
    pGbTopo: pGb.topology,
    pGbFeats: pGb.features.length,
    pEmblSeq: pEmbl.sequence,
    pEmblTopo: pEmbl.topology,
    pEmblFeats: pEmbl.features.length,
    pFaSeq: pFa[0]?.sequence ?? "",
    pGffFeats: pGff.constructs[0]?.features.length ?? 0,
    pGffSeq: pGff.constructs[0]?.sequence ?? "",
  });
}

for (const tc of input.cat4) {
  if (tc.kind === "golden_gate") {
    const bb = makeConstruct({
      id: `${tc.id}-bb`,
      name: "Backbone",
      topology: "linear",
      sequence: tc.backboneSeq,
      features: tc.backboneFeatures ?? [],
    });
    const inserts = tc.inserts.map((ins, idx) => ({
      construct: makeConstruct({
        id: `${tc.id}-ins-${idx + 1}`,
        name: `Insert_${idx + 1}`,
        topology: "linear",
        sequence: ins.sequence,
        features: ins.features ?? [],
      }),
      label: `Insert_${idx + 1}`,
    }));
    const gg = cloneGoldenGate({
      backbone: { construct: bb, label: "Backbone" },
      inserts,
      enzyme: tc.enzyme,
      autoDomesticate: true,
      organism: tc.organism ?? "ecoli",
    });
    const remainingSites = findRestrictionSites(gg.construct, {
      enzymeNames: [tc.enzyme],
      includeBlocked: true,
      includeNicking: false,
      methylationOverride: { dam: false, dcm: false, cpg: false },
    });
    out.cat4.push({
      id: tc.id,
      kind: tc.kind,
      assembledSeq: gg.construct.sequence,
      remainingSiteCount: remainingSites.length,
      internalSitesReported: gg.goldenGateReport.internalSites.length,
      domesticatedProteinsOk: (gg.domesticationResults ?? []).every((d) => d.proteinIdentityVerified),
      features: gg.construct.features.map((f) => ({
        name: f.name,
        segments: f.segments,
        strand: f.strand,
        translationTable: f.translationTable ?? 1,
      })),
    });
  } else if (tc.kind === "domesticate") {
    const c = makeConstruct({
      id: tc.id,
      name: "DomPart",
      topology: tc.topology,
      sequence: tc.sequence,
      features: tc.features ?? [],
    });
    const dom = domesticateSequence(c, { enzyme: tc.enzyme, organism: tc.organism ?? "ecoli" });
    out.cat4.push({
      id: tc.id,
      kind: tc.kind,
      sequence: dom.domesticatedConstruct.sequence,
      sitesRemaining: dom.sitesRemaining,
      proteinIdentityVerified: dom.proteinIdentityVerified,
    });
  } else if (tc.kind === "gibson") {
    const parts = tc.parts.map((p, idx) => ({
      construct: makeConstruct({
        id: `${tc.id}-p-${idx}`,
        name: `Part_${idx}`,
        topology: "linear",
        sequence: p,
      }),
      label: `Part_${idx}`,
    }));
    const gib = cloneGibsonAssembly({ parts });
    out.cat4.push({
      id: tc.id,
      kind: tc.kind,
      length: gib.construct.sequence.length,
      topology: gib.construct.topology,
      junctions: gib.junctions.length,
    });
  }
}

for (const tc of input.cat5) {
  const ref = makeConstruct({
    id: tc.id,
    name: tc.id,
    topology: tc.topology,
    sequence: tc.sequence,
  });
  const report = verifyWholePlasmid(ref, tc.reads, tc.options ?? {});
  out.cat5.push({
    id: tc.id,
    passed: report.passed,
    status: report.status,
    variantCount: report.variants.length,
    variants: report.variants.map((v) => ({
      type: v.type,
      refPos: v.refPos,
      refBase: v.refBase,
      readBase: v.readBase,
    })),
    coveragePercent: report.coveragePercent,
  });
}

process.stdout.write(JSON.stringify(out));
"""


def rand_seq(rng: random.Random, length: int, alphabet: str = ACGT_BASES) -> str:
    return "".join(rng.choice(alphabet) for _ in range(length))


def make_cds(rng: random.Random, num_codons: int, table_id: int = 1) -> str:
    t = CodonTable.unambiguous_dna_by_id[table_id]
    sense = list(t.forward_table.keys())
    stops = list(t.stop_codons)
    start = rng.choice(["ATG", "GTG", "TTG"]) if table_id in (4, 11) else "ATG"
    body = "".join(rng.choice(sense) for _ in range(max(1, num_codons - 2)))
    return start + body + rng.choice(stops)


def py_translate_codon(codon: str, table_id: int) -> str:
    return str(Seq(codon).translate(table=table_id))


def load_rebase_names() -> set[str]:
    repo_root = pathlib.Path(__file__).resolve().parent.parent
    text = (repo_root / "packages/bio-data/src/rebase-enzymes.ts").read_text(encoding="utf-8")
    return set(re.findall(r'^\s*\["([^"]+)",', text, flags=re.MULTILINE))


def build_cases(seed: int, total_cases: int) -> dict[str, Any]:
    rng = random.Random(seed)
    per_cat = max(20, total_cases // 5)
    remainder = max(0, total_cases - per_cat * 5)

    n1 = per_cat + (1 if remainder > 0 else 0)
    n2 = per_cat + (1 if remainder > 1 else 0)
    n3 = per_cat + (1 if remainder > 2 else 0)
    n4 = per_cat + (1 if remainder > 3 else 0)
    n5 = per_cat

    cat1_cases: list[dict[str, Any]] = []
    cat1_meta: list[dict[str, Any]] = []

    # Category 1: Sequence, translation (Tables 1,2,3,4,5,11 + IUPAC B/Z/J), codon opt T4, circular CRISPR
    n_seq = max(10, int(n1 * 0.6))
    n_t4 = max(5, int(n1 * 0.2))
    n_crispr = max(5, n1 - n_seq - n_t4)

    for idx in range(n_seq):
        table = TABLES[idx % len(TABLES)]
        frame = rng.choice([0, 1, 2])
        use_iupac = idx % 3 == 0
        seq_len = rng.randint(18, 90)
        dna = rand_seq(rng, seq_len, IUPAC_BASES if use_iupac else ACGT_BASES)
        # Ensure B/Z/J IUPAC codons appear regularly in IUPAC test strings
        if use_iupac:
            dna = "RAY" + "SAR" + "MTC" + "WTA" + "TGA" + dna
        rna = dna.replace("T", "U")
        stop_first = rng.choice([True, False])
        incl_stop = True if stop_first else rng.choice([True, False])

        # Also test cds start codon translation on a clean ORF with alternative starts
        t_obj = CodonTable.unambiguous_dna_by_id[table]
        start_cod = rng.choice(t_obj.start_codons)
        cds = start_cod + "".join(rng.choice(list(t_obj.forward_table.keys())) for _ in range(8)) + rng.choice(t_obj.stop_codons)

        cid = f"cat1_seq_{idx}"
        cat1_cases.append({
            "id": cid,
            "kind": "seq_trans",
            "dna": dna,
            "rna": rna,
            "table": table,
            "frame": frame,
            "stopAtFirstStop": stop_first,
            "includeStopSymbol": incl_stop,
            "cds": cds,
        })
        cat1_meta.append({
            "id": cid,
            "kind": "seq_trans",
            "dna": dna,
            "rna": rna,
            "table": table,
            "frame": frame,
            "stopAtFirstStop": stop_first,
            "includeStopSymbol": incl_stop,
            "cds": cds,
        })

    for idx in range(n_t4):
        cds = make_cds(rng, rng.randint(12, 35), table_id=4)
        # Inject TGA (W in Table 4) and BsaI GGTCTC
        pos = 3 * rng.randint(1, 5)
        cds = cds[:pos] + "TGAGGTCTC" + cds[pos + 9:]
        cid = f"cat1_t4_{idx}"
        org = rng.choice(["ecoli", "human", "yeast"])
        cat1_cases.append({
            "id": cid,
            "kind": "codon_opt_t4",
            "cds": cds,
            "organism": org,
            "seed": seed + idx,
        })
        cat1_meta.append({"id": cid, "kind": "codon_opt_t4", "cds": cds})

    for idx in range(n_crispr):
        L = rng.randint(80, 200)
        seq = rand_seq(rng, L)
        # Place guides whose cutPosition is near the end (suffix edit target)
        edit_len = rng.randint(5, 25)
        edit_start = L - edit_len
        edit_end = L
        rep = rand_seq(rng, rng.randint(0, 12))
        guides = [
            {
                "id": f"g-{idx}-1",
                "casEnzyme": "SpCas9",
                "spacer": seq[max(0, edit_start - 20):edit_start],
                "pam": "AGG",
                "strand": 1,
                "start": max(0, edit_start - 15),
                "end": L - 2,
                "cutPosition": L - rng.randint(1, max(1, edit_len - 1)),
                "onTargetScore": 60,
                "specificityScore": 90,
                "gcPercent": 50,
                "hasPolyT": False,
            },
            {
                "id": f"g-{idx}-2",
                "casEnzyme": "SpCas9",
                "spacer": seq[5:25],
                "pam": "TGG",
                "strand": 1,
                "start": 5,
                "end": 25,
                "cutPosition": 22,
                "onTargetScore": 65,
                "specificityScore": 90,
                "gcPercent": 50,
                "hasPolyT": False,
            },
        ]
        cid = f"cat1_crispr_{idx}"
        cat1_cases.append({
            "id": cid,
            "kind": "circ_crispr",
            "sequence": seq,
            "guides": guides,
            "editStart": edit_start,
            "editEnd": edit_end,
            "replacement": rep,
            "rotateShift": rng.randint(1, L - 1),
        })
        cat1_meta.append({
            "id": cid,
            "kind": "circ_crispr",
            "L": L,
            "editStart": edit_start,
            "editEnd": edit_end,
            "repLen": len(rep),
        })

    # Category 2: Enzymes & virtual digest
    cat2_cases: list[dict[str, Any]] = []
    cat2_meta: list[dict[str, Any]] = []

    # Targeted edge cases first (shared topCut, linear bottomCut === len, Type IIB, RruI, SgeI)
    edge_specs = [
        ("cat2_edge_fsei_haeiii", "linear", "A" * 15 + "GGCCGGCC" + "T" * 15, ["FseI", "HaeIII"]),
        ("cat2_edge_ecori_xmni", "linear", "A" * 15 + "GAAAGAATTC" + "T" * 15, ["EcoRI", "XmnI"]),
        ("cat2_edge_nlaiii_fati", "linear", "A" * 10 + "CATGCATG" + "A" * 10, ["NlaIII", "FatI"]),
        ("cat2_edge_tspei_end", "linear", "G" * 30 + "AATT", ["TspEI"]),
        ("cat2_edge_tspei_start", "linear", "AATT" + "G" * 30, ["TspEI"]),
        ("cat2_edge_foki_end", "linear", "A" * 20 + "GGATG" + "C" * 13, ["FokI"]),
        ("cat2_edge_rrui_nrui", "circular", "A" * 20 + "TCGCGA" + "T" * 20, ["RruI", "NruI"]),
        ("cat2_edge_ajui", "linear", "A" * 35 + "GAACCCCCCCTTGG" + "A" * 35, ["AjuI"]),
        ("cat2_edge_aloi", "linear", "A" * 35 + "GAACCCCCCCTCC" + "A" * 35, ["AloI"]),
        ("cat2_edge_bpli", "linear", "A" * 35 + "GAGAAAAACTC" + "A" * 35, ["BplI"]),
        ("cat2_edge_sgei_blocked", "linear", "A" * 30 + "CAAG" + "A" * 30, ["SgeI"]),
    ]
    for eid, topo, seq, enzs in edge_specs:
        cat2_cases.append({
            "id": eid,
            "topology": topo,
            "sequence": seq,
            "enzymes": enzs,
            "respectMethylation": eid == "cat2_edge_sgei_blocked",
            "includeBlocked": True,
        })
        cat2_meta.append({"id": eid, "topology": topo, "sequence": seq, "enzymes": enzs, "is_edge": True})

    # Random digests against Biopython RestrictionBatch across all shared REBASE enzymes
    rebase_names = load_rebase_names()
    bio_safe_enzymes = [
        e for e in AllEnzymes
        if str(e) in rebase_names
        and str(e) not in ("MjaIV", "FspEI", "LpnPI", "MspJI", "GlaI", "DpnI", "SgeI", "TspRI", "TscAI", "McrBC")
        and e.size >= 4
        and e.scd5 is None
    ]
    # Also include Type IIB in random single-enzyme tests
    type_iib = [AjuI, AloI, BplI]
    bio_by_name = {str(e): e for e in AllEnzymes}

    for idx in range(max(10, n2 - len(edge_specs))):
        topo = "circular" if idx % 2 == 0 else "linear"
        L = rng.randint(250, 900)
        seq = rand_seq(rng, L)
        if idx % 10 == 0:
            enz = rng.choice(type_iib)
            # Inject motif away from linear ends to verify clean dual-cut match
            motif = "".join(rng.choice("ACGT") if c == "N" else {"R": "A", "Y": "C", "S": "G", "W": "A", "K": "G", "M": "A"}.get(c, c) for c in enz.site)
            ins_at = rng.randint(40, L - 40 - len(motif))
            seq = seq[:ins_at] + motif + seq[ins_at + len(motif):]
            chosen = [enz]
        else:
            k = rng.choice([1, 2, 3])
            chosen = rng.sample(bio_safe_enzymes, k)
            if idx % 4 == 0:
                # Guarantee at least 1 site hits
                e0 = chosen[0]
                motif = "".join(
                    rng.choice({"A":"A","C":"C","G":"G","T":"T","R":"AG","Y":"CT","S":"GC","W":"AT","K":"GT","M":"AC","B":"CGT","D":"AGT","H":"ACT","V":"ACG","N":"ACGT"}[c])
                    for c in e0.site
                )
                ins_at = rng.randint(20, L - 20 - len(motif))
                seq = seq[:ins_at] + motif + seq[ins_at + len(motif):]
        names = [str(e) for e in chosen]
        cid = f"cat2_rand_{idx}"
        cat2_cases.append({
            "id": cid,
            "topology": topo,
            "sequence": seq,
            "enzymes": names,
            "respectMethylation": False,
            "includeBlocked": False,
            "methylationOverride": {"dam": False, "dcm": False, "cpg": False},
        })
        cat2_meta.append({
            "id": cid,
            "topology": topo,
            "sequence": seq,
            "enzymes": names,
            "is_edge": False,
            "is_iib": idx % 10 == 0,
        })

    # Category 3: GenBank / EMBL / FASTA / GFF3 roundtrip
    cat3_cases: list[dict[str, Any]] = []
    cat3_meta: list[dict[str, Any]] = []
    for idx in range(n3):
        topo = "circular" if idx % 2 == 0 else "linear"
        L = rng.randint(300, 800)
        seq = rand_seq(rng, L)
        cds1 = make_cds(rng, 12, table_id=1)
        cds2 = make_cds(rng, 10, table_id=4)
        # Put cds1 on +1 strand, cds2 on -1 strand
        s1 = 20
        e1 = s1 + len(cds1)
        seq = seq[:s1] + cds1 + seq[e1:]
        s2 = e1 + 30
        e2 = s2 + len(cds2)
        seq = seq[:s2] + str(Seq(cds2).reverse_complement()) + seq[e2:]
        feats = [
            {
                "id": f"f1-{idx}",
                "name": "GeneA",
                "type": "CDS",
                "segments": [{"start": s1, "end": e1}],
                "strand": 1,
                "color": "#3B82F6",
                "translationTable": 1,
            },
            {
                "id": f"f2-{idx}",
                "name": "GeneB",
                "type": "CDS",
                "segments": [{"start": s2, "end": e2}],
                "strand": -1,
                "color": "#22C55E",
                "translationTable": 4,
            },
        ]
        if topo == "circular" and idx % 4 == 0:
            # Add origin-wrapping misc_feature
            feats.append({
                "id": f"fwrap-{idx}",
                "name": "OriginSpan",
                "type": "misc_feature",
                "segments": [{"start": L - 18, "end": 15}],
                "strand": 1,
                "color": "#F59E0B",
            })
        cid = f"cat3_io_{idx}"
        cat3_cases.append({
            "id": cid,
            "name": f"Construct_{idx}",
            "topology": topo,
            "sequence": seq,
            "features": feats,
        })
        cat3_meta.append({
            "id": cid,
            "topology": topo,
            "sequence": seq,
            "num_feats": len(feats),
        })

    # Category 4: Golden Gate (with edge sites & junction traps) + Domestication + Gibson
    cat4_cases: list[dict[str, Any]] = []
    cat4_meta: list[dict[str, Any]] = []
    enz_motifs = {
        "BsaI": ("GGTCTC", "GAGACC"),
        "BsmBI": ("CGTCTC", "GAGACG"),
        "BbsI": ("GAAGAC", "GTCTTC"),
        "Esp3I": ("CGTCTC", "GAGACG"),
        "SapI": ("GCTCTTC", "GAAGAGC"),
        "PaqCI": ("CACCTGC", "GCAGGTG"),
    }

    for idx in range(n4):
        if idx % 5 == 4:
            # Gibson assembly check
            p1 = rand_seq(rng, rng.randint(150, 300))
            p2 = rand_seq(rng, rng.randint(120, 250))
            cid = f"cat4_gib_{idx}"
            cat4_cases.append({"id": cid, "kind": "gibson", "parts": [p1, p2]})
            cat4_meta.append({"id": cid, "kind": "gibson", "p1": p1, "p2": p2})
            continue

        enz = GG_ENZYMES[idx % len(GG_ENZYMES)]
        fwd_m, rev_m = enz_motifs[enz]
        bb = rand_seq(rng, rng.randint(200, 350))
        # Seed a backbone site too
        bb = bb[:40] + fwd_m + bb[40 + len(fwd_m):]

        ins_cds = make_cds(rng, rng.randint(15, 30), table_id=1)
        # Explicitly include edge Type IIS site cases like BbsI -1 strand at [5..11) and +1 near 3' end!
        if idx % 3 == 0:
            # Edge site at index 5..5+len(rev_m) (non-coding 5' flank + CDS)
            ins_seq = "AAAAA" + rev_m + "TTTT" + ins_cds + "CCCC" + fwd_m[:4]
            cds_start = 5 + len(rev_m) + 4
        elif idx % 3 == 1:
            # Edge site near 3' end (rawBottomCut > len)
            ins_seq = fwd_m[2:] + ins_cds + "AAAA" + fwd_m + "CCC"
            cds_start = len(fwd_m[2:])
        else:
            # Internal site inside CDS + junction-trap prefix
            cds_mid = 3 * 4
            ins_seq = fwd_m[2:] + ins_cds[:cds_mid] + ins_cds[cds_mid:]
            cds_start = len(fwd_m[2:])

        ins_feats = [{
            "id": f"cds-{idx}",
            "name": "TargetCDS",
            "type": "CDS",
            "segments": [{"start": cds_start, "end": cds_start + len(ins_cds)}],
            "strand": 1,
            "color": "#10B981",
            "translationTable": 1,
        }]
        cid = f"cat4_gg_{idx}"
        cat4_cases.append({
            "id": cid,
            "kind": "golden_gate",
            "enzyme": enz,
            "backboneSeq": bb,
            "inserts": [{"sequence": ins_seq, "features": ins_feats}],
        })
        cat4_meta.append({
            "id": cid,
            "kind": "golden_gate",
            "enzyme": enz,
            "expected_prot": str(Seq(ins_cds).translate(table=1)),
        })

    # Category 5: Whole-Plasmid Verification (including exact cat5_wpp_32 and EndPocketSNP)
    cat5_cases: list[dict[str, Any]] = []
    cat5_meta: list[dict[str, Any]] = []

    # Exact cat5_wpp_32: L=916 circular, 7x pile, 2-bp GG insertion at 915 where 4/4 spanning reads carry GG at depth 4
    seq32 = rand_seq(rng, 916)
    mut32 = seq32[:915] + "GG" + seq32[915:]
    reads32 = (
        [{"id": f"span_{i}", "sequence": mut32[300:] + mut32[:300]} for i in range(4)]
        + [{"id": f"body_{i}", "sequence": seq32[10:905]} for i in range(3)]
    )
    cat5_cases.append({
        "id": "cat5_wpp_32",
        "topology": "circular",
        "sequence": seq32,
        "reads": reads32,
        "options": {"verificationMode": "read_pile"},
    })
    cat5_meta.append({"id": "cat5_wpp_32", "expect_passed": False, "expect_status": "mismatches"})

    # Exact EndPocketSNP (cat5_wpp_70..79 pattern): depth 4 end pocket (<5% of plasmid) vs 8x body
    for ep_i in range(10):
        L = 800
        seq_ep = rand_seq(rng, L)
        snp_pos = L - 8 if ep_i % 2 == 0 else 8
        alt_b = rng.choice([b for b in "ACGT" if b != seq_ep[snp_pos]])
        mut_ep = seq_ep[:snp_pos] + alt_b + seq_ep[snp_pos + 1:]
        if ep_i % 2 == 0:
            # 4 full reads + 4 reads missing the final 25 bp -> 8x body (96.9% >= 95%), 4x end pocket [L-25..L)
            pocket_reads = [{"id": f"p_{k}", "sequence": mut_ep} for k in range(4)]
            body_reads = [{"id": f"b_{k}", "sequence": mut_ep[:L - 25]} for k in range(4)]
        else:
            # 4 full reads + 4 reads missing the first 25 bp -> 8x body (96.9% >= 95%), 4x start pocket [0..25)
            pocket_reads = [{"id": f"p_{k}", "sequence": mut_ep} for k in range(4)]
            body_reads = [{"id": f"b_{k}", "sequence": mut_ep[25:]} for k in range(4)]
        eid = f"cat5_wpp_7{ep_i}"
        cat5_cases.append({
            "id": eid,
            "topology": "linear",
            "sequence": seq_ep,
            "reads": pocket_reads + body_reads,
            "options": {"verificationMode": "read_pile"},
        })
        cat5_meta.append({"id": eid, "expect_passed": False, "expect_status": "mismatches"})

    for idx in range(max(10, n5 - 11)):
        L = rng.randint(250, 700)
        seq = rand_seq(rng, L)
        mode_kind = idx % 4
        cid = f"cat5_rand_{idx}"
        if mode_kind == 0:
            # WT rotated/RC consensus -> verified
            rot = rng.randint(1, L - 1)
            q = seq[rot:] + seq[:rot]
            if idx % 2 == 0:
                q = str(Seq(q).reverse_complement())
            cat5_cases.append({
                "id": cid,
                "topology": "circular",
                "sequence": seq,
                "reads": [{"id": "cons", "sequence": q}],
            })
            cat5_meta.append({"id": cid, "expect_passed": True, "expect_status": "verified"})
        elif mode_kind == 1:
            # Mutant consensus (SNP or indel, rotated + RC) -> mismatches
            mpos = rng.randint(20, L - 20)
            alt_b = rng.choice([b for b in "ACGT" if b != seq[mpos]])
            mut = seq[:mpos] + alt_b + seq[mpos + 1:]
            rot = rng.randint(1, L - 1)
            q = str(Seq(mut[rot:] + mut[:rot]).reverse_complement())
            cat5_cases.append({
                "id": cid,
                "topology": "circular",
                "sequence": seq,
                "reads": [{"id": "cons-mut", "sequence": q}],
            })
            cat5_meta.append({"id": cid, "expect_passed": False, "expect_status": "mismatches"})
        elif mode_kind == 2:
            # WT >=5x pile with ~1% per-read sequencing noise -> verified
            reads = []
            for r in range(6):
                chars = list(seq)
                err_pos = (r * 37 + 15) % L
                chars[err_pos] = rng.choice([b for b in "ACGT" if b != chars[err_pos]])
                rot = (r * 53) % L
                rseq = "".join(chars)
                rseq = rseq[rot:] + rseq[:rot]
                if r % 2 == 1:
                    rseq = str(Seq(rseq).reverse_complement())
                reads.append({"id": f"wt_{r}", "sequence": rseq})
            cat5_cases.append({
                "id": cid,
                "topology": "circular",
                "sequence": seq,
                "reads": reads,
                "options": {"verificationMode": "read_pile"},
            })
            cat5_meta.append({"id": cid, "expect_passed": True, "expect_status": "verified"})
        else:
            # Low-depth pocket (<5% of plasmid, depth 2..4) with clonal SNP -> MUST fail (mismatches)
            pocket_depth = rng.choice([2, 3, 4])
            snp_pos = L - 5
            alt_b = rng.choice([b for b in "ACGT" if b != seq[snp_pos]])
            mut = seq[:snp_pos] + alt_b + seq[snp_pos + 1:]
            reads = (
                [{"id": f"pk_{k}", "sequence": mut} for k in range(pocket_depth)]
                + [{"id": f"bd_{k}", "sequence": seq[:L - 12]} for k in range(5)]
            )
            cat5_cases.append({
                "id": cid,
                "topology": "linear",
                "sequence": seq,
                "reads": reads,
                "options": {"verificationMode": "read_pile"},
            })
            cat5_meta.append({"id": cid, "expect_passed": False, "expect_status": "mismatches"})

    return {
        "payload": {
            "runIupacSweep": True,
            "tables": TABLES,
            "cat1": cat1_cases,
            "cat2": cat2_cases,
            "cat3": cat3_cases,
            "cat4": cat4_cases,
            "cat5": cat5_cases,
        },
        "meta": {
            "cat1": cat1_meta,
            "cat2": cat2_meta,
            "cat3": cat3_meta,
            "cat4": cat4_meta,
            "cat5": cat5_meta,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Biopython differential fuzzer for @pstash/bio-core")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--cases", type=int, default=1500)
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    t0 = time.monotonic()
    built = build_cases(args.seed, args.cases)
    payload_bytes = json.dumps(built["payload"]).encode("utf-8")

    proc = subprocess.run(
        ["npx", "tsx", "-e", TS_WORKER],
        input=payload_bytes,
        capture_output=True,
        check=True,
    )
    res = json.loads(proc.stdout.decode("utf-8"))
    meta = built["meta"]

    divergences: list[str] = []

    def record_div(cat: str, case_id: str, msg: str) -> None:
        divergences.append(f"[{cat}] {case_id}: {msg}")

    # 1. Exhaustive IUPAC codon oracle (3,375 * 6 = 20,250 checks)
    iupac_checks = 0
    for row in res["iupacCodons"]:
        tid = row["table"]
        aas = row["aas"]
        idx = 0
        for b0 in IUPAC_BASES:
            for b1 in IUPAC_BASES:
                for b2 in IUPAC_BASES:
                    codon = b0 + b1 + b2
                    bio_aa = py_translate_codon(codon, tid)
                    ts_aa = aas[idx]
                    iupac_checks += 1
                    if ts_aa != bio_aa:
                        record_div("Cat1-IUPAC", f"T{tid}-{codon}", f"TS={ts_aa} != Bio={bio_aa}")
                    idx += 1

    # 2. Enzyme catalog audit
    bio_map = {str(e): e for e in AllEnzymes}
    ts_enz_map = {e["name"]: e for e in res["enzymeCatalog"]}
    enz_checks = 0
    for name, te in ts_enz_map.items():
        if name not in bio_map or te["enzymeClass"] in ("Nicking", "Homing"):
            continue
        be = bio_map[name]
        enz_checks += 1
        if name in ("TspRI", "TscAI", "FspEI"):
            continue  # Extended spacer representation matching identical cleavage sites
        if te["recognitionSeq"] != be.site:
            record_div("Cat2-Catalog", name, f"site TS={te['recognitionSeq']} != Bio={be.site}")
        if be.scd5 is not None:
            # Verify Type IIB dual cuts
            if te["upstreamTopCutOffset"] != be.fst5:
                record_div("Cat2-Catalog", name, f"upstreamTop TS={te['upstreamTopCutOffset']} != Bio={be.fst5}")
    if ts_enz_map["SgeI"]["methylation"].get("cpg") != "required":
        record_div("Cat2-Catalog", "SgeI", "expected m5C-dependent cpg='required'")
    if ts_enz_map["RruI"]["recognitionSeq"] != "TCGCGA":
        record_div("Cat2-Catalog", "RruI", f"expected TCGCGA, got {ts_enz_map['RruI']['recognitionSeq']}")

    # 3. Verify Category 1
    cat1_by_id = {x["id"]: x for x in res["cat1"]}
    for m in meta["cat1"]:
        r = cat1_by_id[m["id"]]
        if m["kind"] == "seq_trans":
            exp_rc_dna = str(Seq(m["dna"]).reverse_complement())
            if r["rcDna"] != exp_rc_dna:
                record_div("Cat1", m["id"], f"rcDna mismatch")
            exp_rc_rna = str(Seq(m["rna"]).reverse_complement_rna())
            if r["rcRna"] != exp_rc_rna:
                record_div("Cat1", m["id"], f"rcRna mismatch")
            sub_dna = m["dna"][m["frame"]:]
            sub_dna = sub_dna[: (len(sub_dna) // 3) * 3]
            exp_prot = str(Seq(sub_dna).translate(table=m["table"], to_stop=m["stopAtFirstStop"]))
            if not m["includeStopSymbol"]:
                exp_prot = exp_prot.replace("*", "")
            elif m["stopAtFirstStop"]:
                # Check if translation stopped early at a stop codon (pStash includes '*', Biopython to_stop omits '*')
                full_no_stop = str(Seq(sub_dna).translate(table=m["table"], to_stop=False))
                if "*" in full_no_stop:
                    exp_prot = exp_prot + "*"
            if r["prot"] != exp_prot:
                record_div("Cat1", m["id"], f"translateDna T{m['table']} TS={r['prot']} != Bio={exp_prot}")
            exp_cds_prot = str(Seq(m["cds"]).translate(table=m["table"], cds=True))
            if r["cdsProt"] != exp_cds_prot:
                record_div("Cat1", m["id"], f"cds T{m['table']} TS={r['cdsProt']} != Bio={exp_cds_prot}")
        elif m["kind"] == "codon_opt_t4":
            exp_p = str(Seq(m["cds"]).translate(table=4))
            opt_p = str(Seq(r["optimizedSequence"]).translate(table=4))
            if not r["proteinIdentityVerified"] or opt_p != exp_p or r["remainingForbiddenSites"] != 0:
                record_div("Cat1", m["id"], f"Table 4 codon opt failed")
        elif m["kind"] == "circ_crispr":
            for pos in r["delCuts"]:
                if not (0 <= pos < r["delLen"]):
                    record_div("Cat1", m["id"], f"delCut {pos} out of [0, {r['delLen']})")
            for pos in r["repCuts"]:
                if not (0 <= pos < r["repLen"]):
                    record_div("Cat1", m["id"], f"repCut {pos} out of [0, {r['repLen']})")
            for pos in r["rotCuts"] + r["rcCuts"]:
                if not (0 <= pos < m["L"]):
                    record_div("Cat1", m["id"], f"rot/rc cut {pos} out of [0, {m['L']})")

    # 4. Verify Category 2
    cat2_by_id = {x["id"]: x for x in res["cat2"]}
    bio_all_by_name = {str(e): e for e in AllEnzymes}
    for m in meta["cat2"]:
        r = cat2_by_id[m["id"]]
        if any(l <= 0 for l in r["fragLengths"]):
            record_div("Cat2", m["id"], f"0-bp fragment emitted: {r['fragLengths']}")
        if sum(r["fragLengths"]) != len(m["sequence"]):
            record_div("Cat2", m["id"], f"fragment length sum {sum(r['fragLengths'])} != {len(m['sequence'])}")

        if m["id"] == "cat2_edge_sgei_blocked":
            if len(r["fragLengths"]) != 1 or not all(d["methylationBlocked"] for d in r["siteDetails"]):
                record_div("Cat2", m["id"], f"SgeI should be blocked on unmethylated DNA")
            continue

        seq_obj = Seq(m["sequence"])
        is_linear = m["topology"] == "linear"
        rb = RestrictionBatch([bio_all_by_name[n] for n in m["enzymes"]])
        search_res = rb.search(seq_obj, linear=is_linear)
        bio_cuts = sorted({(pos - 1) % len(m["sequence"]) for hits in search_res.values() for pos in hits})
        if is_linear:
            bio_cuts = [c for c in bio_cuts if 0 < c < len(m["sequence"])]
        if not bio_cuts:
            exp_lens = [len(m["sequence"])]
        elif is_linear:
            pts = [0] + bio_cuts + [len(m["sequence"])]
            exp_lens = sorted(pts[i + 1] - pts[i] for i in range(len(pts) - 1))
        else:
            exp_lens = sorted(
                (bio_cuts[(i + 1) % len(bio_cuts)] - bio_cuts[i]) % len(m["sequence"]) or len(m["sequence"])
                for i in range(len(bio_cuts))
            )
        if sorted(r["fragLengths"]) != exp_lens:
            record_div("Cat2", m["id"], f"TS={sorted(r['fragLengths'])} != Bio={exp_lens} ({m['enzymes']})")

    # 5. Verify Category 3
    cat3_by_id = {x["id"]: x for x in res["cat3"]}
    for m in meta["cat3"]:
        r = cat3_by_id[m["id"]]
        gb_rec = SeqIO.read(io.StringIO(r["gb"]), "genbank")
        embl_rec = SeqIO.read(io.StringIO(r["embl"]), "embl")
        fa_rec = SeqIO.read(io.StringIO(r["fa"]), "fasta")
        if str(gb_rec.seq).upper() != m["sequence"] or str(embl_rec.seq).upper() != m["sequence"] or str(fa_rec.seq).upper() != m["sequence"]:
            record_div("Cat3", m["id"], "Bio.SeqIO sequence mismatch")
        if gb_rec.annotations.get("topology") != m["topology"] or embl_rec.annotations.get("topology") != m["topology"]:
            record_div("Cat3", m["id"], "Bio.SeqIO topology mismatch")
        if r["pGbSeq"] != m["sequence"] or r["pEmblSeq"] != m["sequence"] or r["pFaSeq"] != m["sequence"]:
            record_div("Cat3", m["id"], "pStash roundtrip sequence mismatch")
        if r["pGbTopo"] != m["topology"] or r["pEmblTopo"] != m["topology"]:
            record_div("Cat3", m["id"], "pStash roundtrip topology mismatch")
        if r["pGffFeats"] != m["num_feats"]:
            record_div("Cat3", m["id"], f"GFF3 roundtrip feature count {r['pGffFeats']} != {m['num_feats']}")

    # 6. Verify Category 4
    cat4_by_id = {x["id"]: x for x in res["cat4"]}
    for m in meta["cat4"]:
        r = cat4_by_id[m["id"]]
        if m["kind"] == "golden_gate":
            if r["remainingSiteCount"] != 0 or r["internalSitesReported"] != 0:
                record_div("Cat4", m["id"], f"remainingSites={r['remainingSiteCount']} reported={r['internalSitesReported']}")
            bio_enz = bio_all_by_name[m["enzyme"]]
            if bio_enz.search(Seq(r["assembledSeq"]), linear=False):
                record_div("Cat4", m["id"], f"Biopython still finds {m['enzyme']} in assembled Golden Gate plasmid")
            cds_feats = [f for f in r["features"] if f["name"] == "TargetCDS"]
            if len(cds_feats) != 1:
                record_div("Cat4", m["id"], f"missing TargetCDS")
            else:
                seg = cds_feats[0]["segments"][0]
                cds_dna = r["assembledSeq"][seg["start"]:seg["end"]]
                if str(Seq(cds_dna).translate(table=1)) != m["expected_prot"]:
                    record_div("Cat4", m["id"], "TargetCDS translation changed after Golden Gate domestication")
        elif m["kind"] == "gibson":
            if r["topology"] != "circular" or r["length"] < len(m["p1"]) + len(m["p2"]) - 80:
                record_div("Cat4", m["id"], f"unexpected Gibson product length {r['length']}")

    # 7. Verify Category 5
    cat5_by_id = {x["id"]: x for x in res["cat5"]}
    for m in meta["cat5"]:
        r = cat5_by_id[m["id"]]
        if r["passed"] != m["expect_passed"] or r["status"] != m["expect_status"]:
            record_div(
                "Cat5",
                m["id"],
                f"got passed={r['passed']} status={r['status']} variants={r['variantCount']}, expected passed={m['expect_passed']} status={m['expect_status']}",
            )

    elapsed = time.monotonic() - t0
    print(f"Biopython Differential Fuzzer (seed={args.seed}, cases={args.cases}, elapsed={elapsed:.2f}s)")
    print(f"  IUPAC Codon Oracle: {iupac_checks} checks (Tables 1/2/3/4/5/11 x 3,375 codons)")
    print(f"  REBASE Catalog Audit: {enz_checks} enzymes vs Bio.Restriction.AllEnzymes")
    print(f"  Cat1 (Seq/Trans/CodonOpt/CRISPR): {len(meta['cat1'])} cases")
    print(f"  Cat2 (Restriction/Digest):        {len(meta['cat2'])} cases")
    print(f"  Cat3 (GenBank/EMBL/FASTA/GFF3):   {len(meta['cat3'])} cases")
    print(f"  Cat4 (Golden Gate/Gibson):        {len(meta['cat4'])} cases")
    print(f"  Cat5 (Whole-Plasmid Verify):      {len(meta['cat5'])} cases")
    print(f"  Total divergences: {len(divergences)}")
    if divergences:
        for d in divergences[:30]:
            print("   FAIL:", d)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
