import { describe, expect, it } from "vitest";
import { STARTER_PLASMIDS } from "@pstash/bio-core";
import { PStashPluginRegistry, definePStashPlugin } from "./index";

describe("@pstash/plugin-sdk", () => {
  it("validates, registers, queries, and unregisters custom bio-pack plugins", () => {
    const reg = new PStashPluginRegistry();
    const manifest = definePStashPlugin({
      id: "lee-lab.custom-pack",
      name: "Lee Lab Custom Parts",
      version: "1.0.0",
      features: [
        { name: "mScarlet3_tag", type: "reporter", sequence: "ATGGTGAGCAAGGGCGAG" },
      ],
      exporters: [
        {
          id: "upper-seq",
          label: "Plain Sequence",
          extension: "txt",
          mimeType: "text/plain",
          serialize: (c) => c.sequence.toUpperCase(),
        },
      ],
    });

    const summary = reg.register(manifest);
    expect(summary.featureCount).toBe(1);
    expect(summary.exporterCount).toBe(1);
    expect(reg.list()).toHaveLength(1);
    expect(reg.getAllCustomFeatures()[0].name).toBe("mScarlet3_tag");
    expect(reg.getExporter("upper-seq")?.serialize(STARTER_PLASMIDS[0])).toBe(
      STARTER_PLASMIDS[0].sequence.toUpperCase(),
    );
    expect(reg.unregister("lee-lab.custom-pack")).toBe(true);
    expect(reg.list()).toHaveLength(0);
  });

  it("L2.14: rejects missing/empty name, missing/empty version, and duplicate exporter IDs in definePStashPlugin", () => {
    expect(() =>
      definePStashPlugin({
        id: "valid.id",
        name: "   ",
        version: "1.0.0",
      }),
    ).toThrow(/non-empty name/i);

    expect(() =>
      definePStashPlugin({
        id: "valid.id",
        name: undefined as unknown as string,
        version: "1.0.0",
      }),
    ).toThrow(/non-empty name/i);

    expect(() =>
      definePStashPlugin({
        id: "valid.id",
        name: "Valid Name",
        version: "   ",
      }),
    ).toThrow(/non-empty version/i);

    expect(() =>
      definePStashPlugin({
        id: "valid.id",
        name: "Valid Name",
        version: undefined as unknown as string,
      }),
    ).toThrow(/non-empty version/i);

    expect(() =>
      definePStashPlugin({
        id: "valid.id",
        name: "Valid Name",
        version: "1.0.0",
        exporters: [
          {
            id: "dup-exp",
            label: "One",
            extension: "txt",
            mimeType: "text/plain",
            serialize: (c) => c.sequence,
          },
          {
            id: "dup-exp",
            label: "Two",
            extension: "txt",
            mimeType: "text/plain",
            serialize: (c) => c.sequence,
          },
        ],
      }),
    ).toThrow(/Duplicate pStash plugin exporter id/i);
  });
});
