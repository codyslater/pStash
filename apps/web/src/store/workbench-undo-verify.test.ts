import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBaseConstruct } from "@pstash/bio-core";
import { useWorkbenchStore } from "./workbench-store";

function makeSyntheticAb1(
  sequence: string,
  sampleName = "VerifyRead1",
  qualScore = 40,
): Uint8Array {
  const utf8 = new TextEncoder();
  const nBases = sequence.length;
  const nPts = Math.max(20, nBases * 10);
  const channels = {
    G: new Int16Array(nPts),
    A: new Int16Array(nPts),
    T: new Int16Array(nPts),
    C: new Int16Array(nPts),
  };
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
  hv.setUint32(10, 1, false);
  hdr.set(utf8.encode("tdir"), 6);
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

describe("M5.4: undo() and redo() verificationReports & sequenceVerified snapshot", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useWorkbenchStore.getState().resetStarterVault();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears verificationReports and sequenceVerified on undo() after Sanger verification, and restores both on redo()", async () => {
    const targetSeq =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG";
    const construct = createBaseConstruct({
      id: "verify-undo-1",
      name: "VerifyUndoPlasmid",
      sequence: targetSeq,
      topology: "circular",
      moleculeType: "dsDNA",
    });

    const store = useWorkbenchStore.getState();
    store.addConstruct(construct, true);

    expect(useWorkbenchStore.getState().verificationReports[construct.id]).toBeUndefined();
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBeUndefined();

    // Verify full construct via .ab1 trace drop
    const perfectAb1 = makeSyntheticAb1(targetSeq, "FullMatch", 40);
    await useWorkbenchStore.getState().importFiles([makeMockFile("FullMatch.ab1", perfectAb1)]);

    const afterVerify = useWorkbenchStore.getState();
    const verifiedConstruct = afterVerify.constructs.find((c) => c.id === construct.id)!;
    const verifiedReport = afterVerify.verificationReports[construct.id];
    expect(verifiedReport).toBeDefined();
    expect(verifiedReport.passed).toBe(true);
    expect(verifiedReport.status).toBe("verified");
    expect(verifiedConstruct.metadata.inventory?.sequenceVerified).toBe("verified");
    expect(verifiedConstruct.alignments).toHaveLength(1);
    const revAfterVerify = afterVerify.constructRevisions[construct.id];

    // Undo verification -> clears verificationReports[id], restores unverified status & empty alignments
    useWorkbenchStore.getState().undo();

    const afterUndo = useWorkbenchStore.getState();
    const undoneConstruct = afterUndo.constructs.find((c) => c.id === construct.id)!;
    expect(afterUndo.verificationReports[construct.id]).toBeUndefined();
    expect(undoneConstruct.metadata.inventory?.sequenceVerified).toBeUndefined();
    expect(undoneConstruct.alignments).toHaveLength(0);
    expect(afterUndo.constructRevisions[construct.id]).toBe(revAfterVerify + 1);

    // Redo verification -> restores verificationReports[id] and sequenceVerified = "verified"
    useWorkbenchStore.getState().redo();

    const afterRedo = useWorkbenchStore.getState();
    const redoneConstruct = afterRedo.constructs.find((c) => c.id === construct.id)!;
    const redoneReport = afterRedo.verificationReports[construct.id];
    expect(redoneReport).toBeDefined();
    expect(redoneReport.passed).toBe(true);
    expect(redoneReport.status).toBe("verified");
    expect(redoneConstruct.metadata.inventory?.sequenceVerified).toBe("verified");
    expect(redoneConstruct.alignments).toHaveLength(1);
    expect(afterRedo.constructRevisions[construct.id]).toBe(revAfterVerify + 2);
  });

  it("restores prior verificationReports when undoing a subsequent verification or sequence edit", async () => {
    const targetSeq =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG";
    const construct = createBaseConstruct({
      id: "verify-undo-2",
      name: "VerifyUndoPlasmid2",
      sequence: targetSeq,
      topology: "circular",
      moleculeType: "dsDNA",
    });

    useWorkbenchStore.getState().addConstruct(construct, true);

    // 1. First pass verification -> report1 (passed: true)
    const perfectAb1 = makeSyntheticAb1(targetSeq, "ReadA", 40);
    await useWorkbenchStore.getState().importFiles([makeMockFile("ReadA.ab1", perfectAb1)]);
    expect(useWorkbenchStore.getState().verificationReports[construct.id]?.passed).toBe(true);

    // 2. Second verification with mismatched read -> report2 (passed: false, status: mismatches)
    const snpSeq = targetSeq.slice(0, 35) + "TT" + targetSeq.slice(37);
    const snpAb1 = makeSyntheticAb1(snpSeq, "ReadA", 40);
    await useWorkbenchStore.getState().importFiles([makeMockFile("ReadA.ab1", snpAb1)]);
    expect(useWorkbenchStore.getState().verificationReports[construct.id]?.passed).toBe(false);
    expect(useWorkbenchStore.getState().verificationReports[construct.id]?.status).toBe("mismatches");
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBe("mismatches");

    // 3. Undo second verification -> restores report1 and "verified"
    useWorkbenchStore.getState().undo();
    expect(useWorkbenchStore.getState().verificationReports[construct.id]?.passed).toBe(true);
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBe("verified");

    // 4. Edit sequence -> invalidates verificationReports[id] and sets "unverified"
    const current = useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)!;
    useWorkbenchStore.getState().updateConstruct(
      { ...current, sequence: current.sequence.slice(0, -3) },
      "Trim 3 bp",
    );
    expect(useWorkbenchStore.getState().verificationReports[construct.id]).toBeUndefined();
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBe("unverified");

    // 5. Undo sequence edit -> restores report1 and "verified"
    useWorkbenchStore.getState().undo();
    expect(useWorkbenchStore.getState().verificationReports[construct.id]?.passed).toBe(true);
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBe("verified");

    // 6. Redo sequence edit -> clears verificationReports[id] again
    useWorkbenchStore.getState().redo();
    expect(useWorkbenchStore.getState().verificationReports[construct.id]).toBeUndefined();
    expect(
      useWorkbenchStore.getState().constructs.find((c) => c.id === construct.id)?.metadata.inventory
        ?.sequenceVerified,
    ).toBe("unverified");
  });
});
