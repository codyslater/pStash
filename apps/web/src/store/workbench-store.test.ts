import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBaseConstruct,
  parseMultipleConstructs,
  serializeConstruct,
  serializeMultipleConstructs,
  type Construct,
  type MigrationBundle,
  type VerificationReport,
} from "@pstash/bio-core";
import {
  PREFS_KEY,
  STORAGE_KEY,
  base64ToBytes,
  bytesToBase64,
  cleanSequenceForMolecule,
  deduplicateTraceAlignments,
  mapDiskPathToExportFormat,
  parseLabNoteMarkdown,
  resolveTraceVerifyStatus,
  sanitizeConstruct,
  serializeLabNoteMarkdown,
  spliceConstructIntoMultiRecordPayload,
  useWorkbenchStore,
  type TauriInvokeFn,
} from "./workbench-store";

function makeSyntheticAb1(
  sequence: string,
  sampleName = "Read1",
  qualScore = 40,
): Uint8Array {
  const utf8 = new TextEncoder();
  const nBases = sequence.length;
  const nPts = Math.max(20, nBases * 10);
  const channels = { G: new Int16Array(nPts), A: new Int16Array(nPts), T: new Int16Array(nPts), C: new Int16Array(nPts) };
  const peaks = new Int16Array(nBases);
  const quals = new Uint8Array(nBases).fill(qualScore);
  for (let i = 0; i < nBases; i++) {
    const pk = 5 + i * 10;
    peaks[i] = pk;
    const ch = sequence[i]?.toUpperCase() as "A" | "C" | "G" | "T";
    if (ch && ch in channels) {
      channels[ch][pk] = 900;
      if (pk > 0) channels[ch][pk - 1] = 450;
      if (pk + 1 < nPts) channels[ch][pk + 1] = 450;
    }
  }
  const encI16 = (arr: Int16Array) => {
    const out = new Uint8Array(arr.length * 2);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < arr.length; i++) dv.setInt16(i * 2, arr[i], false);
    return out;
  };
  const smpl = new Uint8Array(1 + sampleName.length);
  smpl[0] = sampleName.length;
  smpl.set(utf8.encode(sampleName), 1);
  const specs = [
    { tag: "FWO_", num: 1, elemType: 2, elemSize: 1, numElems: 4, data: utf8.encode("GATC") },
    { tag: "DATA", num: 9, elemType: 4, elemSize: 2, numElems: nPts, data: encI16(channels.G) },
    { tag: "DATA", num: 10, elemType: 4, elemSize: 2, numElems: nPts, data: encI16(channels.A) },
    { tag: "DATA", num: 11, elemType: 4, elemSize: 2, numElems: nPts, data: encI16(channels.T) },
    { tag: "DATA", num: 12, elemType: 4, elemSize: 2, numElems: nPts, data: encI16(channels.C) },
    { tag: "PBAS", num: 2, elemType: 2, elemSize: 1, numElems: nBases, data: utf8.encode(sequence) },
    { tag: "PCON", num: 2, elemType: 1, elemSize: 1, numElems: nBases, data: quals },
    { tag: "PLOC", num: 2, elemType: 4, elemSize: 2, numElems: nBases, data: encI16(peaks) },
    { tag: "SMPL", num: 1, elemType: 18, elemSize: 1, numElems: smpl.length, data: smpl },
  ];
  let offset = 128;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  for (const s of specs) {
    if (s.data.length <= 4) {
      offsets.push(0);
    } else {
      offsets.push(offset);
      chunks.push(s.data);
      offset += s.data.length;
    }
  }
  const dir = new Uint8Array(specs.length * 28);
  const dv = new DataView(dir.buffer);
  specs.forEach((s, i) => {
    const off = i * 28;
    dir.set(utf8.encode(s.tag), off);
    dv.setUint32(off + 4, s.num, false);
    dv.setUint16(off + 8, s.elemType, false);
    dv.setUint16(off + 10, s.elemSize, false);
    dv.setUint32(off + 12, s.numElems, false);
    dv.setUint32(off + 16, s.data.length, false);
    if (s.data.length <= 4) dir.set(s.data, off + 20);
    else dv.setUint32(off + 20, offsets[i], false);
  });
  const hdr = new Uint8Array(128);
  const hv = new DataView(hdr.buffer);
  hdr.set(utf8.encode("ABIF"), 0);
  hv.setUint16(4, 101, false);
  hdr.set(utf8.encode("tdir"), 6);
  hv.setUint32(10, 1, false);
  hv.setUint16(14, 1023, false);
  hv.setUint16(16, 28, false);
  hv.setUint32(18, specs.length, false);
  hv.setUint32(22, specs.length * 28, false);
  hv.setUint32(26, offset, false);
  const total = 128 + chunks.reduce((a, b) => a + b.length, 0) + dir.length;
  const out = new Uint8Array(total);
  out.set(hdr, 0);
  let pos = 128;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(dir, pos);
  return out;
}

function makeMockFile(name: string, bytes: Uint8Array): File {
  return {
    name,
    lastModified: 1700000000000,
    size: bytes.length,
    arrayBuffer: async () => bytes.slice().buffer,
    text: async () => new TextDecoder().decode(bytes),
  } as unknown as File;
}

describe("workbench-store reliability & data integrity", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWorkbenchStore.getState().resetStarterVault();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sanitizes malformed legacy constructs with missing feature segments", () => {
    const raw = {
      id: "malformed-1",
      name: "BrokenLegacy",
      sequence: "ATGCGATCGATCGATCGATCGATCG",
      topology: "circular",
      moleculeType: "dsDNA",
      features: [
        { id: "bad-1", name: "NoSegments", type: "CDS", strand: 1 },
        {
          id: "good-1",
          name: "ValidFeat",
          type: "promoter",
          strand: 1,
          segments: [{ start: 0, end: 10 }],
        },
      ],
      primers: [],
      alignments: [],
      metadata: {},
    };
    const clean = sanitizeConstruct(raw);
    expect(clean).not.toBeNull();
    expect(clean!.features).toHaveLength(1);
    expect(clean!.features[0].name).toBe("ValidFeat");
  });

  it("allocates unique IDs incrementally across batch imports with duplicate IDs", () => {
    const store = useWorkbenchStore.getState();
    const doc1 = createBaseConstruct({
      id: "dup-id",
      name: "Doc 1",
      sequence: "ATGCGATCGATCGATCGATC",
      topology: "circular",
    });
    const doc2 = createBaseConstruct({
      id: "dup-id",
      name: "Doc 2",
      sequence: "GCTAGCTAGCTAGCTAGCTA",
      topology: "circular",
    });

    store.addConstructsBatch([doc1, doc2]);
    const state = useWorkbenchStore.getState();
    const imported1 = state.constructs.find((c) => c.name === "Doc 1");
    const imported2 = state.constructs.find((c) => c.name === "Doc 2");
    expect(imported1).toBeDefined();
    expect(imported2).toBeDefined();
    expect(imported1!.id).not.toBe(imported2!.id);

    // Editing Doc 1 must NEVER overwrite Doc 2
    store.renameConstruct(imported1!.id, "Doc 1 Edited");
    const after = useWorkbenchStore.getState();
    expect(after.constructs.find((c) => c.id === imported2!.id)?.name).toBe("Doc 2");
  });

  it("invalidates sequenceVerified status when sequence is substantively edited", () => {
    const store = useWorkbenchStore.getState();
    const target = store.constructs[0];
    const verified = {
      ...target,
      metadata: {
        ...target.metadata,
        inventory: {
          ...target.metadata.inventory,
          sequenceVerified: "verified" as const,
        },
      },
    };
    store.addConstruct(verified, true);
    const revBefore = useWorkbenchStore.getState().constructRevisions[verified.id];
    store.updateConstruct(
      { ...verified, sequence: verified.sequence.slice(0, -1) },
      "Delete 1 bp",
    );
    const after = useWorkbenchStore.getState();
    const updated = after.constructs.find((c) => c.id === verified.id)!;
    expect(updated.metadata.inventory?.sequenceVerified).toBe("unverified");
    expect(after.constructRevisions[verified.id]).toBe(revBefore + 1);
  });

  it("never lets deleting construct B obstruct undoing edits on construct A", () => {
    const store = useWorkbenchStore.getState();
    const [a, b] = store.constructs;
    const origAName = a.name;

    store.renameConstruct(a.id, "A_Edited");
    store.renameConstruct(b.id, "B_Edited");
    store.deleteConstruct(b.id);

    expect(useWorkbenchStore.getState().undoStack.some((u) => u.constructId === b.id)).toBe(false);
    useWorkbenchStore.getState().undo();
    expect(useWorkbenchStore.getState().constructs.find((c) => c.id === a.id)?.name).toBe(origAName);
    expect(useWorkbenchStore.getState().undoStack).toHaveLength(0);
  });

  it("rejects stale background worker updates via updateConstructIfRevision", () => {
    const store = useWorkbenchStore.getState();
    const target = store.constructs[0];
    const rev0 = store.constructRevisions[target.id] ?? 1;

    // Newer user edit happens before slow worker returns
    store.renameConstruct(target.id, "UserNewName");
    const ok = useWorkbenchStore
      .getState()
      .updateConstructIfRevision({ ...target, name: "StaleWorkerName" }, rev0, "Auto-annotate");
    expect(ok).toBe(false);
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === target.id)?.name,
    ).toBe("UserNewName");
  });

  it("preserves user mapMode preference when switching from linear back to circular", () => {
    const store = useWorkbenchStore.getState();
    store.setMapMode("circular");
    const linearDoc = store.createNewConstruct({
      name: "LinearPCR",
      sequence: "ATGCGATCGATCGATCGATC",
      topology: "linear",
    });
    expect(useWorkbenchStore.getState().activeConstructId).toBe(linearDoc.id);
    expect(useWorkbenchStore.getState().mapMode).toBe("circular");
  });

  it("honors overwrite oligo sequences and rename tab selection in applyMigrationBundle", () => {
    const store = useWorkbenchStore.getState();
    const existingOligo = store.oligos[0];
    const existingConstruct = store.constructs[0];
    const newSeq = "CCCCCCCCCCCCCCCCCCCC";

    const bundle: MigrationBundle = {
      schemaVersion: "1.0.0",
      source: "snapgene",
      detectedAt: new Date().toISOString(),
      constructs: [
        {
          construct: createBaseConstruct({
            id: "incoming-renamed-id",
            name: existingConstruct.name,
            sequence: "ATGCGATCGATCGATCGATCGATCGATCGATC",
            topology: "circular",
          }),
          folder: "",
          sourceFile: "incoming.dna",
          originalFormat: "snapgene",
        },
      ],
      customFeatures: [],
      enzymeSets: [],
      oligos: [
        {
          id: existingOligo.id,
          name: existingOligo.name,
          sequence: newSeq,
          tags: [],
          sourceFile: "oligos.csv",
        },
      ],
      crisprGuides: [],
      labNotes: [],
      diagnostics: [],
    };

    // Overwrite strategy should replace the oligo sequence in store
    store.applyMigrationBundle(bundle, "overwrite", false);
    const updatedOligo = useWorkbenchStore
      .getState()
      .oligos.find((o) => o.name === existingOligo.name);
    expect(updatedOligo?.sequence).toBe(newSeq);

    // Rename strategy should select the newly renamed construct (not the old one)
    const beforeIds = new Set(useWorkbenchStore.getState().constructs.map((c) => c.id));
    store.applyMigrationBundle(bundle, "rename", false);
    const activeAfterRename = useWorkbenchStore.getState().activeConstructId;
    expect(activeAfterRename).not.toBeNull();
    expect(beforeIds.has(activeAfterRename!)).toBe(false);
  });

  it("separates UI prefs key from durable documents key and updates fontPreset", () => {
    expect(PREFS_KEY).not.toBe(STORAGE_KEY);
    const store = useWorkbenchStore.getState();
    expect(store.fontPreset).toBe("native");

    store.setFontPreset("plex");
    expect(useWorkbenchStore.getState().fontPreset).toBe("plex");
    if (typeof document !== "undefined") {
      expect(document.documentElement.dataset.fontPreset).toBe("plex");
    }
    if (typeof window !== "undefined") {
      const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}") as {
        fontPreset?: string;
      };
      expect(saved.fontPreset).toBe("plex");
    }

    // Restore default
    store.setFontPreset("native");
    expect(useWorkbenchStore.getState().fontPreset).toBe("native");
  });

  it("persists uiScale and supports stepping/resetting via shortcuts", () => {
    const store = useWorkbenchStore.getState();
    expect(store.uiScale).toBe("default");

    store.stepUiScale(1);
    expect(useWorkbenchStore.getState().uiScale).toBe("large");
    if (typeof document !== "undefined") {
      expect(document.documentElement.dataset.uiScale).toBe("large");
    }

    store.stepUiScale(-1);
    expect(useWorkbenchStore.getState().uiScale).toBe("default");

    store.stepUiScale(-1);
    expect(useWorkbenchStore.getState().uiScale).toBe("compact");

    store.resetUiScale();
    expect(useWorkbenchStore.getState().uiScale).toBe("default");
    if (typeof window !== "undefined") {
      const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}") as {
        uiScale?: string;
      };
      expect(saved.uiScale).toBe("default");
    }
  });

  it("B1: supports circular origin-wrapping delete/replace, RNA U preservation, and protein edit guards", () => {
    const store = useWorkbenchStore.getState();
    // Circular 20-bp plasmid: AAAAACCCCCGGGGGTTTTT
    const circ = createBaseConstruct({
      id: "circ-b1",
      name: "CircB1",
      sequence: "AAAAACCCCCGGGGGTTTTT",
      topology: "circular",
      moleculeType: "dsDNA",
    });
    store.addConstruct(circ, true);

    // Replace circular origin-wrapping [17, 3) ("TTT" + "AAA") -> "GG" (deletes 6 bp, inserts 2 bp -> len 16)
    store.editActiveSequence("replace", 17, 3, "GG");
    let updated = useWorkbenchStore.getState().constructs.find((c) => c.id === "circ-b1");
    expect(updated?.sequence.length).toBe(16);
    expect(updated?.sequence).toBe("AACCCCCGGGGGTTGG");
    const selAfterReplace = useWorkbenchStore.getState().selection;
    expect(selAfterReplace).not.toBeNull();
    expect(selAfterReplace!.start).toBeGreaterThanOrEqual(0);
    expect(selAfterReplace!.end).toBeLessThanOrEqual(16);

    // Delete across origin on circular construct [14, 2) -> deletes 4 bp -> len 12
    store.editActiveSequence("delete", 14, 2);
    updated = useWorkbenchStore.getState().constructs.find((c) => c.id === "circ-b1");
    expect(updated?.sequence.length).toBe(12);
    expect(updated?.sequence).toBe("CCCCCGGGGGTT");

    // RNA molecule preserves U rather than forcing T
    expect(cleanSequenceForMolecule("AUGC-T 123", "RNA")).toBe("AUGCU");
    const rna = createBaseConstruct({
      id: "rna-b1",
      name: "RnaB1",
      sequence: "AUGCAUGC",
      topology: "linear",
      moleculeType: "RNA",
    });
    store.addConstruct(rna, true);
    store.editActiveSequence("insert", 4, 4, "UUU");
    const updatedRna = useWorkbenchStore.getState().constructs.find((c) => c.id === "rna-b1");
    expect(updatedRna?.sequence).toBe("AUGCUUUAUGC");

    // Protein construct blocks nucleotide sequence editing cleanly
    const prot = createBaseConstruct({
      id: "prot-b1",
      name: "ProtB1",
      sequence: "MVSKGEELFT",
      topology: "linear",
      moleculeType: "protein",
    });
    store.addConstruct(prot, true);
    store.editActiveSequence("insert", 2, 2, "AAA");
    const updatedProt = useWorkbenchStore.getState().constructs.find((c) => c.id === "prot-b1");
    expect(updatedProt?.sequence).toBe("MVSKGEELFT");
    expect(
      useWorkbenchStore
        .getState()
        .toasts.some((t) => /protein sequence edits are not supported/i.test(t.title)),
    ).toBe(true);
  });

  it("B2: distinguishes mismatches/mixed-peaks from insufficient_coverage and deduplicates re-dropped traces", async () => {
    const mismatchesReport = {
      passed: false,
      status: "mismatches",
      variants: [],
      alignments: [],
      coverage: [],
      summary: "Mixed peaks",
    } as unknown as VerificationReport;
    expect(resolveTraceVerifyStatus(mismatchesReport)).toBe("mismatches");
    expect(
      resolveTraceVerifyStatus({
        ...mismatchesReport,
        status: "insufficient_coverage",
      }),
    ).toBe("unverified");
    expect(
      resolveTraceVerifyStatus({
        ...mismatchesReport,
        passed: true,
        status: "verified",
      }),
    ).toBe("verified");

    const deduped = deduplicateTraceAlignments(
      [
        {
          id: "aln-old",
          readName: "F1",
          readFormat: "ab1",
          sourceFile: "F1.ab1",
          strand: 1,
          refStart: 0,
          refEnd: 50,
          alignedLength: 50,
          identityPercent: 100,
          variants: [],
          passed: true,
          createdAt: "2026-12-17T00:00:00.000Z",
        },
        {
          id: "aln-other",
          readName: "R1",
          readFormat: "ab1",
          sourceFile: "R1.ab1",
          strand: -1,
          refStart: 60,
          refEnd: 110,
          alignedLength: 50,
          identityPercent: 100,
          variants: [],
          passed: true,
          createdAt: "2026-12-17T00:00:00.000Z",
        },
      ],
      [
        {
          id: "aln-new",
          readName: "F1",
          readFormat: "ab1",
          sourceFile: "F1.ab1",
          strand: 1,
          refStart: 0,
          refEnd: 50,
          alignedLength: 50,
          identityPercent: 98,
          variants: [],
          passed: false,
          createdAt: "2026-12-17T00:01:00.000Z",
        },
      ],
      ["F1.ab1"],
      ["F1"],
    );
    expect(deduped.map((a) => a.id)).toEqual(["aln-other", "aln-new"]);

    // End-to-end importFiles with a mismatched trace on an active construct (never false "Insufficient Coverage")
    const store = useWorkbenchStore.getState();
    const targetSeq =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG";
    const target = createBaseConstruct({
      id: "target-b2",
      name: "TargetB2",
      sequence: targetSeq,
      topology: "circular",
      moleculeType: "dsDNA",
    });
    store.addConstruct(target, true);

    // Introduce 2 clear SNPs inside the read so verification fails cleanly
    const readWithSnp =
      targetSeq.slice(0, 35) + "TT" + targetSeq.slice(37, 85);
    const ab1 = makeSyntheticAb1(readWithSnp, "SangerF", 40);
    await store.importFiles([makeMockFile("SangerF.ab1", ab1)]);
    const afterFirst = useWorkbenchStore.getState();
    const updatedTarget = afterFirst.constructs.find((c) => c.id === "target-b2");
    expect(updatedTarget?.alignments.length).toBe(1);
    expect(updatedTarget?.metadata.inventory?.sequenceVerified).toBe("mismatches");
    expect(
      afterFirst.toasts.some((t) => /insufficient coverage/i.test(t.title)),
    ).toBe(false);

    // Re-dropping the exact same trace must replace rather than stack duplicate alignments
    await store.importFiles([makeMockFile("SangerF.ab1", ab1)]);
    const afterRedrop = useWorkbenchStore
      .getState()
      .constructs.find((c) => c.id === "target-b2");
    expect(afterRedrop?.alignments.length).toBe(1);
    expect(
      useWorkbenchStore.getState().loadedTracesByConstruct["target-b2"]?.traces.length,
    ).toBe(1);
  });

  it("B5: stages dropped .ab1 traces into Make Contig mode when no construct is active", async () => {
    const store = useWorkbenchStore.getState();
    // Clear active selection / constructs
    const ids = [...store.openTabIds];
    for (const id of ids) {
      store.closeTab(id);
    }
    expect(useWorkbenchStore.getState().activeConstructId).toBeNull();

    const seq = "ATGCGTACGTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGC";
    const ab1 = makeSyntheticAb1(seq, "DeNovoRead1", 40);
    await store.importFiles([makeMockFile("DeNovoRead1.ab1", ab1)]);

    const next = useWorkbenchStore.getState();
    expect(next.pendingContigTraces.length).toBe(1);
    expect(next.pendingContigTraces[0].sequence).toBe(seq);
    expect(next.rightInspectorTab).toBe("verify");
    expect(next.verifySubMode).toBe("contig");
    expect(next.rightInspectorOpen).toBe(true);
    expect(
      next.toasts.some((t) => /for contig assembly/i.test(t.title)),
    ).toBe(true);
  });

  it("Vault Folder & Multi-Record Disk Preservation: preserves sibling records #2..N and redirects FASTA annotations to .pstash.json sidecar", async () => {
    const rec1 = createBaseConstruct({
      id: "rec-1",
      name: "PlasmidOne",
      sequence: "ATGCGTACGTAGCTAGCTAGCTAGCTAG",
      topology: "circular",
      moleculeType: "dsDNA",
    });
    const rec2 = createBaseConstruct({
      id: "rec-2",
      name: "PlasmidTwo",
      sequence: "GGCCAATTGGCCAATTGGCCAATT",
      topology: "linear",
      moleculeType: "dsDNA",
    });

    const multiGbRaw = serializeMultipleConstructs([rec1, rec2], "genbank");
    const multiGbStr =
      typeof multiGbRaw === "string"
        ? multiGbRaw
        : new TextDecoder().decode(multiGbRaw);
    const multiFastaRaw = serializeMultipleConstructs([rec1, rec2], "fasta");
    const multiFastaStr =
      typeof multiFastaRaw === "string"
        ? multiFastaRaw
        : new TextDecoder().decode(multiFastaRaw);

    const diskFiles = new Map<string, Uint8Array>([
      [
        "/vault/batch.gb",
        new TextEncoder().encode(multiGbStr),
      ],
      [
        "/vault/seqs.fasta",
        new TextEncoder().encode(multiFastaStr),
      ],
    ]);

    const writtenPaths: string[] = [];
    const mockInvoke: TauriInvokeFn = async <T,>(
      cmd: string,
      args?: Record<string, unknown>,
    ): Promise<T> => {
      if (cmd === "vault_read_dir") {
        return [
          {
            name: "batch.gb",
            path: "/vault/batch.gb",
            relativePath: "batch.gb",
            isDir: false,
            sizeBytes: diskFiles.get("/vault/batch.gb")!.length,
            modifiedMs: 1,
          },
          {
            name: "seqs.fasta",
            path: "/vault/seqs.fasta",
            relativePath: "seqs.fasta",
            isDir: false,
            sizeBytes: diskFiles.get("/vault/seqs.fasta")!.length,
            modifiedMs: 1,
          },
        ] as unknown as T;
      }
      if (cmd === "vault_read_file") {
        const p = String(args?.path);
        const bytes = diskFiles.get(p);
        if (!bytes) throw new Error(`Missing ${p}`);
        return {
          path: p,
          name: p.split("/").pop(),
          bytesBase64: bytesToBase64(bytes),
        } as unknown as T;
      }
      if (cmd === "vault_write_file") {
        const p = String(args?.path);
        writtenPaths.push(p);
        if (typeof args?.text === "string") {
          diskFiles.set(p, new TextEncoder().encode(args.text));
        } else if (typeof args?.bytesBase64 === "string") {
          diskFiles.set(p, base64ToBytes(args.bytesBase64));
        }
        return undefined as unknown as T;
      }
      throw new Error(`Unexpected command: ${cmd}`);
    };

    const store = useWorkbenchStore.getState();
    const count = await store.openVaultFolder("/vault", mockInvoke);
    expect(count).toBe(4);

    // Edit record #1 of /vault/batch.gb and save back
    const loadedRec1Gb = useWorkbenchStore
      .getState()
      .constructs.find(
        (c) =>
          c.name === "PlasmidOne" &&
          useWorkbenchStore.getState().diskSourcesByConstructId[c.id]?.path === "/vault/batch.gb",
      )!;
    expect(loadedRec1Gb).toBeDefined();
    useWorkbenchStore.getState().updateConstruct(
      { ...loadedRec1Gb, sequence: "TTTTTTTTTTTTTTTTTTTTTTTTTTTT" },
      "Edit record 1",
    );
    const savedGb = await useWorkbenchStore
      .getState()
      .saveConstructToVault(loadedRec1Gb.id, mockInvoke);
    expect(savedGb).toBe(true);

    const parsedGbAfter = parseMultipleConstructs(
      diskFiles.get("/vault/batch.gb")!,
      "batch.gb",
    );
    expect(parsedGbAfter.length).toBe(2);
    expect(parsedGbAfter[0].sequence).toBe("TTTTTTTTTTTTTTTTTTTTTTTTTTTT");
    expect(parsedGbAfter[1].sequence).toBe(rec2.sequence);

    // Add a feature to record #1 of /vault/seqs.fasta -> redirects annotations to .pstash.json sidecar
    const loadedRec1Fa = useWorkbenchStore
      .getState()
      .constructs.find(
        (c) =>
          c.name === "PlasmidOne" &&
          useWorkbenchStore.getState().diskSourcesByConstructId[c.id]?.path === "/vault/seqs.fasta",
      )!;
    expect(loadedRec1Fa).toBeDefined();
    const annotatedFa: Construct = {
      ...loadedRec1Fa,
      features: [
        {
          id: "feat-1",
          name: "PromoterX",
          type: "promoter",
          strand: 1,
          segments: [{ start: 0, end: 10 }],
          color: "#6366f1",
        },
      ],
    };
    useWorkbenchStore.getState().updateConstruct(annotatedFa, "Annotate FASTA");
    const savedFa = await useWorkbenchStore
      .getState()
      .saveConstructToVault(loadedRec1Fa.id, mockInvoke);
    expect(savedFa).toBe(true);
    expect(writtenPaths.some((p) => p.endsWith(".pstash.json"))).toBe(true);
    const parsedFaAfter = parseMultipleConstructs(
      diskFiles.get("/vault/seqs.fasta")!,
      "seqs.fasta",
    );
    expect(parsedFaAfter.length).toBe(2);

    // Disk export format mapping + EMBL/GFF3 serialization check
    expect(mapDiskPathToExportFormat("construct.embl")).toBe("embl");
    expect(mapDiskPathToExportFormat("construct.gff3")).toBe("gff3");
    const emblOut = serializeConstruct(rec1, "embl");
    const gffOut = serializeConstruct(rec1, "gff3");
    expect(typeof emblOut === "string" ? emblOut : new TextDecoder().decode(emblOut)).toContain("ID   ");
    expect(typeof gffOut === "string" ? gffOut : new TextDecoder().decode(gffOut)).toContain("##gff-version");
    // Direct helper check for spliceConstructIntoMultiRecordPayload sidecar flag
    const directSplice = spliceConstructIntoMultiRecordPayload(
      new TextEncoder().encode(multiFastaStr),
      annotatedFa,
      { path: "/vault/solo.fasta", format: "fasta", recordIndex: 0, recordName: annotatedFa.name },
    );
    expect(directSplice.redirectedFeaturesToSidecar).toBe(true);
    expect(directSplice.sidecar?.path).toContain(".pstash.json");
  });

  it("B3: supports notebook ViewMode, appendToTodaysNote, vault notes/*.md sync, and bench gel asset helpers", async () => {
    const store = useWorkbenchStore.getState();

    // 1. ViewMode "notebook"
    store.setViewMode("notebook");
    expect(useWorkbenchStore.getState().viewMode).toBe("notebook");
    store.setViewMode("split");

    // 2. appendToTodaysNote creates today's note at index 0, appends timestamped blocks, and optionally switches viewMode
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    const expectedTitle = `${yyyy}-${mm}-${dd} — Lab Notebook`;

    const firstNote = store.appendToTodaysNote(
      "### Verification QC\n\nVerified [[@pET28a-eGFP]] at 100% coverage.\n\n![[verify:pET28a-eGFP]]",
      "pET28a-eGFP",
      false,
    );
    expect(firstNote.title).toBe(expectedTitle);
    expect(useWorkbenchStore.getState().notes[0].id).toBe(firstNote.id);
    expect(useWorkbenchStore.getState().activeNoteId).toBe(firstNote.id);
    expect(firstNote.linkedConstructNames).toContain("pET28a-eGFP");
    expect(
      useWorkbenchStore
        .getState()
        .toasts.some((t) => t.title.includes(expectedTitle)),
    ).toBe(true);

    // Second append reuses same daily note and refreshes linkedConstructNames + viewMode
    const secondNote = useWorkbenchStore
      .getState()
      .appendToTodaysNote(
        "Designed guides for [[@pUC19]].",
        "pUC19",
        true,
      );
    expect(secondNote.id).toBe(firstNote.id);
    expect(secondNote.linkedConstructNames).toEqual(
      expect.arrayContaining(["pET28a-eGFP", "pUC19"]),
    );
    expect(useWorkbenchStore.getState().viewMode).toBe("notebook");

    // 3. Unsaved dirty note protection & vault notes/*.md loading + debounced write
    useWorkbenchStore.getState().resetStarterVault();
    const unsavedNote = {
      ...useWorkbenchStore.getState().notes[0],
      content: "# Unsaved Local Edit\n\nKeep me over older disk copy!",
    };
    useWorkbenchStore.getState().updateNote(unsavedNote);

    const diskOlderSameId = serializeLabNoteMarkdown({
      id: unsavedNote.id,
      title: unsavedNote.title,
      tags: ["disk-old"],
      updatedAt: "2025-01-01T00:00:00.000Z",
      content: "# Stale Disk Copy",
    });
    const diskBrandNew = serializeLabNoteMarkdown({
      id: "note-disk-fresh",
      title: "Disk Protocol Note",
      tags: ["protocol", "vault"],
      updatedAt: "2026-12-17T10:00:00.000Z",
      content: "Loaded from vault disk with [[@pUC19]].",
    });

    const diskFiles = new Map<string, Uint8Array>([
      ["/vault/notes/old-starter.md", new TextEncoder().encode(diskOlderSameId)],
      ["/vault/notes/disk-protocol.md", new TextEncoder().encode(diskBrandNew)],
    ]);

    const writtenNotePaths: string[] = [];
    const mockInvoke: TauriInvokeFn = async <T,>(
      cmd: string,
      args?: Record<string, unknown>,
    ): Promise<T> => {
      if (cmd === "vault_read_dir") {
        return [
          {
            name: "old-starter.md",
            path: "/vault/notes/old-starter.md",
            relativePath: "notes/old-starter.md",
            isDir: false,
            sizeBytes: diskFiles.get("/vault/notes/old-starter.md")!.length,
            modifiedMs: 1735689600000,
          },
          {
            name: "disk-protocol.md",
            path: "/vault/notes/disk-protocol.md",
            relativePath: "notes/disk-protocol.md",
            isDir: false,
            sizeBytes: diskFiles.get("/vault/notes/disk-protocol.md")!.length,
            modifiedMs: 1765965600000,
          },
        ] as unknown as T;
      }
      if (cmd === "vault_read_file") {
        const p = String(args?.path);
        const bytes = diskFiles.get(p);
        if (!bytes) throw new Error(`Missing ${p}`);
        return {
          path: p,
          name: p.split("/").pop(),
          bytesBase64: bytesToBase64(bytes),
        } as unknown as T;
      }
      if (cmd === "vault_write_file") {
        const p = String(args?.path);
        writtenNotePaths.push(p);
        if (typeof args?.text === "string") {
          diskFiles.set(p, new TextEncoder().encode(args.text));
        } else if (typeof args?.bytesBase64 === "string") {
          diskFiles.set(p, base64ToBytes(args.bytesBase64));
        }
        return undefined as unknown as T;
      }
      throw new Error(`Unexpected command: ${cmd}`);
    };

    await useWorkbenchStore.getState().openVaultFolder("/vault", mockInvoke);
    const afterOpen = useWorkbenchStore.getState();

    // Unsaved dirty note was NOT overwritten by disk copy
    const preserved = afterOpen.notes.find((n) => n.id === unsavedNote.id);
    expect(preserved?.content).toContain("Unsaved Local Edit");

    // Brand new disk note WAS loaded and mapped in noteFilesById
    const loadedFresh = afterOpen.notes.find((n) => n.id === "note-disk-fresh");
    expect(loadedFresh).toBeDefined();
    expect(loadedFresh?.linkedConstructNames).toEqual(["pUC19"]);
    expect(afterOpen.noteFilesById["note-disk-fresh"]).toBe("/vault/notes/disk-protocol.md");

    // Mutating note via updateNote & appendToTodaysNote triggers debounced atomic vault_write_file
    useWorkbenchStore.getState().updateNote({
      ...loadedFresh!,
      content: "Updated content on disk with [[@pET28a-eGFP]].",
    });
    useWorkbenchStore.getState().appendToTodaysNote("Bench gel verified.", "pUC19");
    await vi.advanceTimersByTimeAsync(350);

    expect(writtenNotePaths).toContain("/vault/notes/disk-protocol.md");
    expect(
      writtenNotePaths.some((p) => p.startsWith("/vault/notes/") && p.endsWith(".md")),
    ).toBe(true);
    const diskUpdatedRaw = new TextDecoder().decode(
      diskFiles.get("/vault/notes/disk-protocol.md")!,
    );
    const reparsed = parseLabNoteMarkdown(diskUpdatedRaw);
    expect(reparsed.content).toContain("Updated content on disk");
    expect(reparsed.linkedConstructNames).toEqual(["pET28a-eGFP"]);

    // 4. saveBenchGelAsset & loadBenchGelAssetDataUrl in Desktop mode
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const pngFile = {
      name: "EcoRI Digest Gel.png",
      type: "image/png",
      size: pngBytes.length,
      arrayBuffer: async () => pngBytes.slice().buffer,
    } as unknown as File;

    const assetRef = await useWorkbenchStore
      .getState()
      .saveBenchGelAsset(pngFile, mockInvoke);
    expect(assetRef).toMatch(/^notes\/assets\/\d+-EcoRI_Digest_Gel\.png$/);
    expect(diskFiles.has(`/vault/${assetRef}`)).toBe(true);

    const loadedDataUrl = await useWorkbenchStore
      .getState()
      .loadBenchGelAssetDataUrl(assetRef, mockInvoke);
    expect(loadedDataUrl).toBe(`data:image/png;base64,${bytesToBase64(pngBytes)}`);

    // Unsupported SVG upload must fail cleanly
    const svgFile = {
      name: "evil.svg",
      type: "image/svg+xml",
      size: 64,
      arrayBuffer: async () => new TextEncoder().encode("<svg></svg>").buffer,
    } as unknown as File;
    await expect(
      useWorkbenchStore.getState().saveBenchGelAsset(svgFile, mockInvoke),
    ).rejects.toThrow(/Unsupported bench gel image format/i);

    // 5. Browser-only mode (no vaultFolderPath): 2 MiB size cap + safe PNG data URL
    useWorkbenchStore.getState().setVaultFolderPath(null);
    const oversizedPng = {
      name: "huge.png",
      type: "image/png",
      size: 3 * 1024 * 1024,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as File;
    await expect(
      useWorkbenchStore.getState().saveBenchGelAsset(oversizedPng),
    ).rejects.toThrow(/2 MiB/i);

    const browserDataUrl = await useWorkbenchStore
      .getState()
      .saveBenchGelAsset(pngFile);
    expect(browserDataUrl).toBe(`data:image/png;base64,${bytesToBase64(pngBytes)}`);
  });
});
