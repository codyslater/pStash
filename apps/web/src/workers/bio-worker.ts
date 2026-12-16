/**
 * CrackGene Bio Web Worker
 *
 * Offloads CPU-intensive restriction site scanning (`findRestrictionSites`)
 * and fuzzy k-mer plasmid auto-annotation (`autoAnnotateConstruct`) off the UI thread.
 */

import {
  type AutoAnnotateOptions,
  type AutoAnnotateResult,
  type Construct,
  type CutSite,
  type FindRestrictionSitesOptions,
  autoAnnotateConstruct,
  findRestrictionSites,
} from "@crackgene/bio-core";

export type BioWorkerRequest =
  | {
      id: number;
      type: "findRestrictionSites";
      construct: Construct;
      options?: FindRestrictionSitesOptions;
    }
  | {
      id: number;
      type: "autoAnnotate";
      construct: Construct;
      options?: AutoAnnotateOptions;
    };

export type BioWorkerResponse =
  | {
      id: number;
      type: "findRestrictionSites";
      ok: true;
      cutSites: CutSite[];
    }
  | {
      id: number;
      type: "autoAnnotate";
      ok: true;
      result: AutoAnnotateResult;
    }
  | {
      id: number;
      type: "error";
      ok: false;
      error: string;
    };

self.onmessage = (event: MessageEvent<BioWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "findRestrictionSites") {
      const cutSites = findRestrictionSites(msg.construct, msg.options);
      const response: BioWorkerResponse = {
        id: msg.id,
        type: "findRestrictionSites",
        ok: true,
        cutSites,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === "autoAnnotate") {
      const result = autoAnnotateConstruct(msg.construct, msg.options);
      const response: BioWorkerResponse = {
        id: msg.id,
        type: "autoAnnotate",
        ok: true,
        result,
      };
      self.postMessage(response);
    }
  } catch (err) {
    const response: BioWorkerResponse = {
      id: msg.id,
      type: "error",
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
