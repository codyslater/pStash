import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBaseConstruct, type MigrationBundle } from "@pstash/bio-core";
import {
  PREFS_KEY,
  STORAGE_KEY,
  sanitizeConstruct,
  useWorkbenchStore,
} from "./workbench-store";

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
});
