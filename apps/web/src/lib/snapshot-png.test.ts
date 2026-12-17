import { afterEach, describe, expect, it, vi } from "vitest";
import { PUC19_CONSTRUCT } from "@pstash/bio-core";
import { createIntegrationTransport } from "./ai-client";
import { rasterizeConstructMapPng } from "./snapshot-png";

describe("rasterizeConstructMapPng", () => {
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;

  afterEach(() => {
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        writable: true,
        value: originalDocument,
      });
    }
    if (originalImage === undefined) {
      delete (globalThis as { Image?: unknown }).Image;
    } else {
      Object.defineProperty(globalThis, "Image", {
        configurable: true,
        writable: true,
        value: originalImage,
      });
    }
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
    vi.restoreAllMocks();
  });

  it("renders circular & linear SVGs onto a 2x offscreen canvas and revokes object URLs", async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const capturedBlobs: Blob[] = [];
    const revokedUrls: string[] = [];
    let lastCanvas: { width: number; height: number } | null = null;
    const scaleCalls: Array<[number, number]> = [];
    const drawImageCalls: Array<[number, number, number, number]> = [];

    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return "blob:pstash-test-svg";
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    class MockImage {
      naturalWidth = 840;
      naturalHeight = 720;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    Object.defineProperty(globalThis, "Image", {
      configurable: true,
      writable: true,
      value: MockImage,
    });

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        createElement: (tag: string) => {
          expect(tag).toBe("canvas");
          const canvas = {
            width: 0,
            height: 0,
            getContext: (kind: string) => {
              expect(kind).toBe("2d");
              return {
                clearRect: vi.fn(),
                scale: (sx: number, sy: number) => scaleCalls.push([sx, sy]),
                drawImage: (_img: unknown, x: number, y: number, w: number, h: number) =>
                  drawImageCalls.push([x, y, w, h]),
              };
            },
            toBlob: (cb: (b: Blob | null) => void, mime?: string) => {
              expect(mime).toBe("image/png");
              cb(new Blob([fakePng], { type: "image/png" }));
            },
          };
          lastCanvas = canvas;
          return canvas;
        },
      },
    });

    const circularPng = await rasterizeConstructMapPng(PUC19_CONSTRUCT);
    expect(Array.from(circularPng)).toEqual(Array.from(fakePng));
    expect(lastCanvas).toEqual(expect.objectContaining({ width: 1680, height: 1440 }));
    expect(scaleCalls[0]).toEqual([2, 2]);
    expect(drawImageCalls[0]).toEqual([0, 0, 840, 720]);
    expect(revokedUrls).toEqual(["blob:pstash-test-svg"]);
    expect(await capturedBlobs[0].text()).toContain("pUC19");

    const linearPng = await rasterizeConstructMapPng({
      ...PUC19_CONSTRUCT,
      topology: "linear",
    });
    expect(Array.from(linearPng)).toEqual(Array.from(fakePng));
    expect(revokedUrls).toHaveLength(2);
    expect(await capturedBlobs[1].text()).toContain('class="backbone"');
  });

  it("forwards bodyBase64 cleanly via Tauri api_proxy_request and decodes to Uint8Array in browser fetch", async () => {
    const rawBinary = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x42]);
    const bodyBase64 = Buffer.from(rawBinary).toString("base64");
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;

    try {
      // 1. Browser fetch fallback decodes bodyBase64 -> Uint8Array
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {},
      });
      let capturedFetchBody: unknown;
      globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        capturedFetchBody = init?.body;
        return new Response(JSON.stringify({ id: "fu-1", status: "uploaded" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;

      const transport = createIntegrationTransport();
      const browserRes = await transport({
        url: "https://api.notion.com/v1/file_uploads/fu-1/send",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=test" },
        bodyBase64,
      });
      expect(browserRes.ok).toBe(true);
      expect(capturedFetchBody).toBeInstanceOf(Uint8Array);
      expect(Array.from(capturedFetchBody as Uint8Array)).toEqual(Array.from(rawBinary));

      // 2. Tauri Desktop proxy forwards bodyBase64 without setting body
      const invokeCalls: Array<{ cmd: string; payload: unknown }> = [];
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {
          __TAURI_INTERNALS__: {
            invoke: async (cmd: string, payload: unknown) => {
              invokeCalls.push({ cmd, payload });
              return { status: 200, ok: true, text: '{"status":"uploaded"}', headers: {} };
            },
          },
        },
      });
      const tauriRes = await transport({
        url: "https://api.notion.com/v1/file_uploads/fu-1/send",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=test" },
        bodyBase64,
      });
      expect(tauriRes.ok).toBe(true);
      expect(invokeCalls).toHaveLength(1);
      expect(invokeCalls[0].cmd).toBe("api_proxy_request");
      expect(invokeCalls[0].payload).toEqual({
        req: {
          url: "https://api.notion.com/v1/file_uploads/fu-1/send",
          method: "POST",
          headers: { "Content-Type": "multipart/form-data; boundary=test" },
          bodyBase64,
        },
      });
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          writable: true,
          value: originalWindow,
        });
      }
    }
  });
});
