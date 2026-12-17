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
} from "@pstash/bio-core";
import type { BioWorkerRequest, BioWorkerResponse } from "./bio-worker";

const WORKER_REQUEST_TIMEOUT_MS = 15_000;
const MAX_CONSECUTIVE_WORKER_FAILURES = 3;
const WORKER_COOLDOWN_MS = 15_000;

type PendingResolver = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup?: () => void;
};

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let consecutiveWorkerFailures = 0;
let workerCooldownUntil = 0;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingResolver>();

function cancelWorkerRequest(id: number): boolean {
  const entry = pendingRequests.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  entry.cleanup?.();
  pendingRequests.delete(id);
  return true;
}

function failAllPending(reason: string): void {
  for (const [, p] of pendingRequests) {
    clearTimeout(p.timer);
    p.cleanup?.();
    p.reject(new Error(reason));
  }
  pendingRequests.clear();
}

function handleWorkerCrash(worker: Worker, reason: string): void {
  consecutiveWorkerFailures += 1;
  if (consecutiveWorkerFailures >= MAX_CONSECUTIVE_WORKER_FAILURES) {
    workerCooldownUntil = Date.now() + WORKER_COOLDOWN_MS;
  }
  try {
    worker.terminate();
  } catch {
    // ignore
  }
  if (sharedWorker === worker) {
    sharedWorker = null;
  }
  failAllPending(reason);
}

function getWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") return null;
  if (consecutiveWorkerFailures >= MAX_CONSECUTIVE_WORKER_FAILURES) {
    if (Date.now() < workerCooldownUntil) return null;
    // Allow recovery attempt after cooldown window
    consecutiveWorkerFailures = 0;
    workerCooldownUntil = 0;
  }
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL("./bio-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<BioWorkerResponse>) => {
      const res = event.data;
      if (!res || typeof res.id !== "number") return;
      consecutiveWorkerFailures = 0;
      const pending = pendingRequests.get(res.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pending.cleanup?.();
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
      handleWorkerCrash(worker, "Bio worker failed; falling back to main thread.");
    };
    worker.onmessageerror = () => {
      handleWorkerCrash(
        worker,
        "Bio worker message deserialization failed; falling back to main thread.",
      );
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

function postWorkerRequest<T>(
  reqBuilder: (id: number) => BioWorkerRequest,
  fallback: () => T,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.resolve([] as unknown as T);
  }
  const worker = getWorker();
  if (!worker) {
    return Promise.resolve(fallback());
  }
  const id = nextRequestId++;
  return new Promise<T>((resolve) => {
    let settled = false;
    let onAbort: (() => void) | null = null;
    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
        onAbort = null;
      }
    };
    const finish = (val: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const timer = setTimeout(() => {
      if (!cancelWorkerRequest(id)) return;
      finish(fallback());
    }, WORKER_REQUEST_TIMEOUT_MS);

    onAbort = () => {
      cancelWorkerRequest(id);
      settled = true;
      cleanup();
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    pendingRequests.set(id, {
      resolve: (val) => finish(val as T),
      reject: () => finish(fallback()),
      timer,
      cleanup,
    });

    try {
      worker.postMessage(reqBuilder(id));
    } catch {
      cancelWorkerRequest(id);
      finish(fallback());
    }
  });
}

export async function runFindRestrictionSitesAsync(
  construct: Construct,
  options?: FindRestrictionSitesOptions,
  signal?: AbortSignal,
): Promise<CutSite[]> {
  return postWorkerRequest<CutSite[]>(
    (id) => ({
      id,
      type: "findRestrictionSites",
      construct,
      options,
    }),
    () => findRestrictionSites(construct, options),
    signal,
  );
}

export async function runAutoAnnotateAsync(
  construct: Construct,
  customFeatures: CustomFeatureEntry[] = [],
  options?: AutoAnnotateOptions,
  signal?: AbortSignal,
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
    signal,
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

    const controller = new AbortController();
    setIsScanning(true);

    const options: FindRestrictionSitesOptions =
      activeEnzymes.length > 0
        ? { enzymeNames: activeEnzymes, includeBlocked: true }
        : { includeBlocked: true };

    void runFindRestrictionSitesAsync(construct, options, controller.signal).then(
      (sites) => {
        if (!controller.signal.aborted) {
          setCutSites(sites);
          setIsScanning(false);
        }
      },
    );

    return () => {
      controller.abort();
    };
  }, [construct, enzymesKey, seqKey]);

  return { cutSites, isScanning, scanning: isScanning };
}
