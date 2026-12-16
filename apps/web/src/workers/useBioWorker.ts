/**
 * React hook wrapping `bio-worker.ts` with per-request deadlines, `messageerror`
 * recovery, stale-result clearing, and automatic graceful main-thread fallback
 * (for headless/jsdom test environments or restricted CSP contexts).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AutoAnnotateOptions,
  type AutoAnnotateResult,
  type Construct,
  type CustomFeatureEntry,
  type CutSite,
  type FeatureTemplate,
  type FindRestrictionSitesOptions,
  autoAnnotateConstruct,
  findRestrictionSites,
} from "@crackgene/bio-core";
import type { BioWorkerRequest, BioWorkerResponse } from "./bio-worker";

const WORKER_REQUEST_TIMEOUT_MS = 15_000;

type PendingResolver = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingResolver>();

function failAllPending(reason: string): void {
  for (const [, p] of pendingRequests) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  pendingRequests.clear();
}

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL("./bio-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<BioWorkerResponse>) => {
      const res = event.data;
      if (!res || typeof res.id !== "number") return;
      const pending = pendingRequests.get(res.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingRequests.delete(res.id);
      if (!res.ok) {
        pending.reject(new Error(res.error));
      } else if (res.type === "findRestrictionSites") {
        pending.resolve(res.cutSites);
      } else if (res.type === "autoAnnotate") {
        pending.resolve(res.result);
      }
    };
    worker.onerror = () => {
      workerFailed = true;
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      sharedWorker = null;
      failAllPending("Bio worker failed; falling back to main thread.");
    };
    worker.onmessageerror = () => {
      workerFailed = true;
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      sharedWorker = null;
      failAllPending("Bio worker message deserialization failed; falling back to main thread.");
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

function postWorkerRequest<T>(
  reqBuilder: (id: number) => BioWorkerRequest,
  fallback: () => T,
): Promise<T> {
  const worker = getWorker();
  if (!worker) {
    return Promise.resolve(fallback());
  }
  const id = nextRequestId++;
  return new Promise<T>((resolve) => {
    let settled = false;
    const finish = (val: T) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const timer = setTimeout(() => {
      const entry = pendingRequests.get(id);
      if (!entry) return;
      pendingRequests.delete(id);
      finish(fallback());
    }, WORKER_REQUEST_TIMEOUT_MS);

    pendingRequests.set(id, {
      resolve: (val) => finish(val as T),
      reject: () => finish(fallback()),
      timer,
    });

    try {
      worker.postMessage(reqBuilder(id));
    } catch {
      clearTimeout(timer);
      pendingRequests.delete(id);
      finish(fallback());
    }
  });
}

export async function runFindRestrictionSitesAsync(
  construct: Construct,
  options?: FindRestrictionSitesOptions,
): Promise<CutSite[]> {
  return postWorkerRequest<CutSite[]>(
    (id) => ({
      id,
      type: "findRestrictionSites",
      construct,
      options,
    }),
    () => findRestrictionSites(construct, options),
  );
}

export async function runAutoAnnotateAsync(
  construct: Construct,
  customFeatures: CustomFeatureEntry[] = [],
  options?: AutoAnnotateOptions,
): Promise<AutoAnnotateResult> {
  const mappedCustom: FeatureTemplate[] = customFeatures
    .filter((f) => f.moleculeType !== "protein" && f.sequence.length >= 6)
    .map((f) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      sequence: f.sequence,
      color: f.color,
      strand: f.strand,
      description: f.notes,
    }));

  const mergedOptions: AutoAnnotateOptions = {
    preserveExisting: true,
    ...options,
    customFeatures: [...(options?.customFeatures ?? []), ...mappedCustom],
  };

  return postWorkerRequest<AutoAnnotateResult>(
    (id) => ({
      id,
      type: "autoAnnotate",
      construct,
      options: mergedOptions,
    }),
    () => autoAnnotateConstruct(construct, mergedOptions),
  );
}

export function useBioWorker() {
  const scanRestrictionSites = useCallback(
    (construct: Construct, options?: FindRestrictionSitesOptions) =>
      runFindRestrictionSitesAsync(construct, options),
    [],
  );

  const autoAnnotate = useCallback(
    (
      construct: Construct,
      customFeatures?: CustomFeatureEntry[],
      options?: AutoAnnotateOptions,
    ) => runAutoAnnotateAsync(construct, customFeatures, options),
    [],
  );

  return { scanRestrictionSites, autoAnnotate };
}

/**
 * Reactive hook computing restriction sites off-thread whenever the active
 * construct sequence, methylation state, or selected enzyme list changes.
 * Immediately clears stale results when switching constructs so cut sites from
 * construct A never bleed onto construct B while scanning.
 */
export function useConstructCutSites(
  construct: Construct | null,
  activeEnzymes: string[],
): { cutSites: CutSite[]; isScanning: boolean; scanning: boolean } {
  const [cutSites, setCutSites] = useState<CutSite[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const lastConstructIdRef = useRef<string | null>(null);

  const enzymesKey = activeEnzymes.join(",");
  const seqKey = construct
    ? `${construct.id}:${construct.sequence.length}:${construct.topology}:${construct.metadata.methylation.dam}:${construct.metadata.methylation.dcm}:${construct.metadata.methylation.cpg}:${construct.metadata.updatedAt}`
    : "";

  useEffect(() => {
    if (!construct || construct.moleculeType === "protein") {
      lastConstructIdRef.current = construct?.id ?? null;
      setCutSites([]);
      setIsScanning(false);
      return;
    }

    // Immediately clear stale sites when switching to a different construct
    if (lastConstructIdRef.current !== construct.id) {
      lastConstructIdRef.current = construct.id;
      setCutSites([]);
    }

    let cancelled = false;
    setIsScanning(true);

    const options: FindRestrictionSitesOptions =
      activeEnzymes.length > 0
        ? { enzymeNames: activeEnzymes, includeBlocked: true }
        : { includeBlocked: true };

    void runFindRestrictionSitesAsync(construct, options).then((sites) => {
      if (!cancelled) {
        setCutSites(sites);
        setIsScanning(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [construct, enzymesKey, seqKey]);

  return { cutSites, isScanning, scanning: isScanning };
}
