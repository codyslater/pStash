import { describe, expect, it } from "vitest";
import { PUC19_CONSTRUCT } from "../fixtures/starter-plasmids";
import {
  buildPStashDeepLink,
  decodeEmbedConstructPayload,
  encodeEmbedConstructPayload,
  parsePStashDeepLink,
} from "./deep-link";

describe("pstash:// deep-link & #embed payload helpers", () => {
  it("builds and strictly parses valid navigation deep links", () => {
    const link = buildPStashDeepLink({
      construct: "pUC19",
      view: "split",
      feature: "AmpR",
      range: { start: 1629, end: 2489 },
      tab: "verify",
    });
    expect(link).toBe(
      "pstash://open?construct=pUC19&view=split&feature=AmpR&range=1629..2489&tab=verify",
    );

    expect(parsePStashDeepLink(link)).toEqual({
      construct: "pUC19",
      view: "split",
      feature: "AmpR",
      range: { start: 1629, end: 2489 },
      tab: "verify",
    });
  });

  it("rejects unsafe schemes, credentials, and non-open actions in parsePStashDeepLink", () => {
    expect(parsePStashDeepLink("javascript:alert(1)")).toBeNull();
    expect(parsePStashDeepLink("https://evil.example/open?construct=pUC19")).toBeNull();
    expect(parsePStashDeepLink("pstash://exec?cmd=rm")).toBeNull();
    expect(parsePStashDeepLink("pstash://user:pass@open?construct=pUC19")).toBeNull();
    expect(parsePStashDeepLink("pstash://open?construct=bad\r\ninject")).toBeNull();
  });

  it("round-trips construct payloads via compact #embed token and validates corruption", () => {
    const token = encodeEmbedConstructPayload(PUC19_CONSTRUCT);
    expect(token.startsWith("v1.")).toBe(true);
    const decoded = decodeEmbedConstructPayload(`#embed=${token}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.name).toBe(PUC19_CONSTRUCT.name);
    expect(decoded?.sequence).toBe(PUC19_CONSTRUCT.sequence);
    expect(decoded?.features.length).toBe(PUC19_CONSTRUCT.features.length);

    expect(decodeEmbedConstructPayload("v1.not+valid!base64")).toBeNull();
    expect(decodeEmbedConstructPayload("v2.abc")).toBeNull();
  });
});
