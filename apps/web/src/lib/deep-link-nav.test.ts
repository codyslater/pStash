import { beforeEach, describe, expect, it } from "vitest";
import { createBaseConstruct, type Construct } from "@pstash/bio-core";
import { applyPStashDeepLink } from "./deep-link-nav";
import { useWorkbenchStore } from "../store/workbench-store";

function makeTestConstruct(
  id: string,
  name: string,
  sequence: string,
  features: Construct["features"] = [],
): Construct {
  const base = createBaseConstruct({
    id,
    name,
    sequence,
    topology: "circular",
    moleculeType: "dsDNA",
  });
  return {
    ...base,
    features,
  };
}

describe("applyPStashDeepLink", () => {
  beforeEach(() => {
    const pUC19 = makeTestConstruct("c-puc19", "pUC19", "ATG".repeat(1000), [
      {
        id: "feat-ampr",
        name: "AmpR",
        type: "resistance",
        strand: 1,
        color: "#22C55E",
        segments: [{ start: 1629, end: 2489 }],
      },
      {
        id: "feat-wrap",
        name: "OriginSpan",
        type: "misc_feature",
        strand: -1,
        color: "#6366F1",
        segments: [
          { start: 2900, end: 3000 },
          { start: 0, end: 120 },
        ],
      },
    ]);
    const pET = makeTestConstruct("c-pet", "pET28a-eGFP", "GCTA".repeat(800));

    useWorkbenchStore.setState({
      constructs: [pUC19, pET],
      openTabIds: ["c-puc19", "c-pet"],
      activeConstructId: "c-pet",
      viewMode: "map",
      rightInspectorOpen: false,
      rightInspectorTab: "features",
      limsOpen: false,
      limsSelectedEntityId: null,
      selection: null,
      toasts: [],
      notes: [
        {
          id: "note-daily-2026-12-17",
          title: "2026-12-17 — Lab Notebook",
          content: "# Daily Log\n\nChecked [[@pUC19]].",
          tags: ["daily"],
          updatedAt: "2026-12-17T12:00:00.000Z",
          linkedConstructNames: ["pUC19"],
        },
      ],
      activeNoteId: null,
    });
  });

  it("routes construct, feature span, view mode, inspector tab, and origin-wrapping features", () => {
    const handled = applyPStashDeepLink(
      "pstash://open?construct=pUC19&view=split&feature=AmpR&tab=verify",
    );
    expect(handled).toBe(true);

    const state = useWorkbenchStore.getState();
    expect(state.activeConstructId).toBe("c-puc19");
    expect(state.viewMode).toBe("split");
    expect(state.rightInspectorTab).toBe("verify");
    expect(state.rightInspectorOpen).toBe(true);
    expect(state.selection).toEqual({
      start: 1629,
      end: 2489,
      wrapsOrigin: false,
    });

    const wrapHandled = applyPStashDeepLink(
      "pstash://open?construct=pUC19&feature=OriginSpan",
    );
    expect(wrapHandled).toBe(true);
    expect(useWorkbenchStore.getState().selection).toEqual({
      start: 2900,
      end: 120,
      wrapsOrigin: true,
    });
  });

  it("routes explicit range, LIMS entity modal, and dated ELN note", () => {
    expect(
      applyPStashDeepLink("pstash://open?construct=pET28a-eGFP&range=40..120"),
    ).toBe(true);
    expect(useWorkbenchStore.getState().selection).toEqual({
      start: 40,
      end: 120,
      wrapsOrigin: false,
    });

    expect(applyPStashDeepLink("pstash://open?entity=PLM-0001")).toBe(true);
    expect(useWorkbenchStore.getState().limsOpen).toBe(true);
    expect(useWorkbenchStore.getState().limsSelectedEntityId).toBe("PLM-0001");

    expect(applyPStashDeepLink("pstash://open?note=2026-12-17")).toBe(true);
    const noteState = useWorkbenchStore.getState();
    expect(noteState.activeNoteId).toBe("note-daily-2026-12-17");
    expect(noteState.viewMode).toBe("notebook");
  });

  it("shows a warning toast when target construct is missing and rejects unsafe URLs", () => {
    expect(applyPStashDeepLink("pstash://open?construct=MissingPlasmid")).toBe(
      true,
    );
    const toasts = useWorkbenchStore.getState().toasts;
    expect(toasts.some((t) => t.kind === "warning" && /not found/i.test(t.title))).toBe(
      true,
    );

    expect(applyPStashDeepLink("javascript:alert(1)")).toBe(false);
    expect(applyPStashDeepLink("pstash://exec?cmd=rm")).toBe(false);
  });
});
