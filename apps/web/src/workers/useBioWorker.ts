/**
 * React hook wrapping `bio-worker.ts` with automatic graceful main-thread fallback
 * (for headless/jsdom test environments or restricted CSP contexts).
 */

import { useCallback, useEffect, useState } from "react";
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

type PendingResolver = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
};

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingResolver>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL("./bio-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<BioWorkerResponse>) => {
      const res = event.data;
      const pending = pendingRequests.get(res.id);
      if (!pending) return;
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
      sharedWorker = null;
      for (const [, p] of pendingRequests) {
        p.reject(new Error("Bio worker failed; falling back to main thread."));
      }
      pendingRequests.clear();
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

export async function runFindRestrictionSitesAsync(
  construct: Construct,
  options?: FindRestrictionSitesOptions,
): Promise<CutSite[]> {
  const worker = getWorker();
  if (!worker) {
    return findRestrictionSites(construct, options);
  }
  const id = nextRequestId++;
  return new Promise<CutSite[]>((resolve) => {
    pendingRequests.set(id, {
      resolve: (val) => resolve(val as CutSite[]),
      reject: () => resolve(findRestrictionSites(construct, options)),
    });
    const req: BioWorkerRequest = {
      id,
      type: "findRestrictionSites",
      construct,
      options,
    };
    worker.postMessage(req);
  });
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

  const worker = getWorker();
  if (!worker) {
    return autoAnnotateConstruct(construct, mergedOptions);
  }
  const id = nextRequestId++;
  return new Promise<AutoAnnotateResult>((resolve) => {
    pendingRequests.set(id, {
      resolve: (val) => resolve(val as AutoAnnotateResult),
      reject: () => resolve(autoAnnotateConstruct(construct, mergedOptions)),
    });
    const req: BioWorkerRequest = {
      id,
      type: "autoAnnotate",
      construct,
      options: mergedOptions,
    };
    worker.postMessage(req);
  });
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
 */
export function useConstructCutSites(
  construct: Construct | null,
  activeEnzymes: string[],
): { cutSites: CutSite[]; scanning: boolean } {
  const [cutSites, setCutSites] = useState<CutSite[]>([]);
  const [scanning, setScanning] = useState(false);

  const enzymesKey = activeEnzymes.join(",");
  const seqKey = construct
    ? `${construct.id}:${construct.sequence.length}:${construct.topology}:${construct.metadata.methylation.dam}:${construct.metadata.methylation.dcm}:${construct.metadata.methylation.cpg}:${construct.metadata.updatedAt}`
    : "";

  useEffect(() => {
    if (!construct) {
      setCutSites([]);
      setScanning(false);
      return;
    }
    let cancelled = false;
    setScanning(true);

    const options: FindRestrictionSitesOptions =
      activeEnzymes.length > 0
        ? { enzymeNames: activeEnzymes, includeBlocked: true }
        : { includeBlocked: true };

    void runFindRestrictionSitesAsync(construct, options).then((sites) => {
      if (!cancelled) {
        setCutSites(sites);
        setScanning(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [construct, enzymesKey, seqKey]);

  return { cutSites, scanning };
}
