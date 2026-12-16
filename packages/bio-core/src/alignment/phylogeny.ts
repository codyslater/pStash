/**
 * Phylogenetic Tree Reconstruction (Neighbor-Joining & UPGMA) and Newick (`.nwk`) Codec.
 *
 * Computes evolutionary distance matrices directly from MSA aligned sequences:
 * - DNA/RNA: p-distance, Jukes-Cantor (JC69), Kimura 2-Parameter (K2P)
 * - Protein: p-distance, Poisson correction
 * Builds rooted UPGMA or midpoint-rooted Neighbor-Joining trees with branch lengths
 * and round-trip Newick serialization.
 */

export type DistanceModel = "p_distance" | "jukes_cantor" | "kimura_2p" | "poisson";
export type TreeMethod = "neighbor_joining" | "upgma";

export interface PhyloNode {
  id: string;
  name?: string;
  branchLength: number;
  children: PhyloNode[];
}

export interface PhyloTreeResult {
  method: TreeMethod;
  model: DistanceModel;
  root: PhyloNode;
  newick: string;
  distanceMatrix: number[][];
  labels: string[];
}

const TRANSITIONS = new Set(["AG", "GA", "CT", "TC", "CU", "UC"]);

/**
 * Compute pairwise evolutionary distance between two equal-length aligned sequences.
 */
export function computePairwiseDistance(
  seqA: string,
  seqB: string,
  model: DistanceModel,
): number {
  const len = Math.min(seqA.length, seqB.length);
  let valid = 0;
  let diffs = 0;
  let transitions = 0;
  let transversions = 0;

  const normalizeRna = model !== "poisson";
  for (let i = 0; i < len; i++) {
    let a = seqA[i].toUpperCase();
    let b = seqB[i].toUpperCase();
    if (normalizeRna) {
      if (a === "U") a = "T";
      if (b === "U") b = "T";
    }
    if (a === "-" || b === "-" || a === "N" || b === "N" || a === "X" || b === "X") {
      continue;
    }
    valid++;
    if (a !== b) {
      diffs++;
      if (TRANSITIONS.has(a + b)) transitions++;
      else transversions++;
    }
  }
  // Non-overlapping sequence pair has maximum divergence (1.0), never identical distance (0)
  if (valid === 0) return 1.0;
  const p = diffs / valid;

  if (model === "p_distance") return p;
  if (model === "jukes_cantor") {
    const clamped = Math.min(p, 0.74);
    return -0.75 * Math.log(1 - (4 / 3) * clamped);
  }
  if (model === "kimura_2p") {
    const P = transitions / valid;
    const Q = transversions / valid;
    const w1 = Math.max(0.01, 1 - 2 * P - Q);
    const w2 = Math.max(0.01, 1 - 2 * Q);
    return -0.5 * Math.log(w1) - 0.25 * Math.log(w2);
  }
  // Poisson protein distance
  const clamped = Math.min(p, 0.95);
  return -Math.log(1 - clamped);
}

/**
 * Build a symmetric N x N distance matrix from aligned sequences.
 */
export function buildDistanceMatrix(
  alignedSequences: ReadonlyArray<string>,
  model: DistanceModel,
): number[][] {
  const n = alignedSequences.length;
  const mat: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = computePairwiseDistance(alignedSequences[i], alignedSequences[j], model);
      mat[i][j] = d;
      mat[j][i] = d;
    }
  }
  return mat;
}

/**
 * Reconstruct a phylogenetic tree via Neighbor-Joining (Saitou & Nei, 1987) or UPGMA.
 */
export function buildPhylogeneticTree(
  entries: ReadonlyArray<{ id: string; name: string; alignedSequence: string }>,
  options: { method?: TreeMethod; model?: DistanceModel } = {},
): PhyloTreeResult {
  const method: TreeMethod = options.method ?? "neighbor_joining";
  const model: DistanceModel = options.model ?? "jukes_cantor";
  const labels = entries.map((e) => e.name || e.id);
  const distMatrix = buildDistanceMatrix(
    entries.map((e) => e.alignedSequence),
    model,
  );

  if (entries.length === 0) {
    const empty: PhyloNode = { id: "root", branchLength: 0, children: [] };
    return { method, model, root: empty, newick: "();", distanceMatrix: [], labels: [] };
  }
  if (entries.length === 1) {
    const single: PhyloNode = { id: entries[0].id, name: labels[0], branchLength: 0, children: [] };
    return {
      method,
      model,
      root: single,
      newick: `${escapeNewickLabel(labels[0])}:0;`,
      distanceMatrix: distMatrix,
      labels,
    };
  }

  let nodes: PhyloNode[] = entries.map((e, i) => ({
    id: e.id || `leaf-${i}`,
    name: labels[i],
    branchLength: 0,
    children: [],
  }));
  let sizes: number[] = entries.map(() => 1);
  let heights: number[] = entries.map(() => 0);
  let D: number[][] = distMatrix.map((row) => [...row]);
  let internalIdx = 1;

  if (method === "upgma") {
    while (nodes.length > 1) {
      let bestI = 0;
      let bestJ = 1;
      let minD = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          if (D[i][j] < minD) {
            minD = D[i][j];
            bestI = i;
            bestJ = j;
          }
        }
      }
      const newHeight = minD / 2;
      const left = { ...nodes[bestI], branchLength: Math.max(0, newHeight - heights[bestI]) };
      const right = { ...nodes[bestJ], branchLength: Math.max(0, newHeight - heights[bestJ]) };
      const merged: PhyloNode = {
        id: `node-${internalIdx++}`,
        branchLength: 0,
        children: [left, right],
      };

      const remainingIdx = nodes
        .map((_, idx) => idx)
        .filter((idx) => idx !== bestI && idx !== bestJ);
      const newDists = remainingIdx.map(
        (k) => (D[bestI][k] * sizes[bestI] + D[bestJ][k] * sizes[bestJ]) / (sizes[bestI] + sizes[bestJ]),
      );

      const nextNodes = [...remainingIdx.map((idx) => nodes[idx]), merged];
      const nextSizes = [...remainingIdx.map((idx) => sizes[idx]), sizes[bestI] + sizes[bestJ]];
      const nextHeights = [...remainingIdx.map((idx) => heights[idx]), newHeight];
      const m = nextNodes.length;
      const nextD: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
      for (let r = 0; r < remainingIdx.length; r++) {
        for (let c = r + 1; c < remainingIdx.length; c++) {
          nextD[r][c] = D[remainingIdx[r]][remainingIdx[c]];
          nextD[c][r] = nextD[r][c];
        }
        nextD[r][m - 1] = newDists[r];
        nextD[m - 1][r] = newDists[r];
      }
      nodes = nextNodes;
      sizes = nextSizes;
      heights = nextHeights;
      D = nextD;
    }
  } else {
    // Saitou-Nei Neighbor-Joining
    while (nodes.length > 2) {
      const n = nodes.length;
      const rowSums = D.map((row) => row.reduce((a, b) => a + b, 0));
      let bestI = 0;
      let bestJ = 1;
      let minQ = Infinity;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const q = (n - 2) * D[i][j] - rowSums[i] - rowSums[j];
          if (q < minQ) {
            minQ = q;
            bestI = i;
            bestJ = j;
          }
        }
      }
      const dIJ = D[bestI][bestJ];
      const rawI = 0.5 * dIJ + (rowSums[bestI] - rowSums[bestJ]) / (2 * (n - 2));
      const rawJ = dIJ - rawI;
      // Symmetric NJ limb clamping preserves limbI + limbJ = dIJ invariant to taxon ordering
      let limbI: number;
      let limbJ: number;
      if (rawI < 0) {
        limbI = 0;
        limbJ = Math.max(0, dIJ);
      } else if (rawJ < 0) {
        limbJ = 0;
        limbI = Math.max(0, dIJ);
      } else {
        limbI = rawI;
        limbJ = rawJ;
      }
      const merged: PhyloNode = {
        id: `node-${internalIdx++}`,
        branchLength: 0,
        children: [
          { ...nodes[bestI], branchLength: limbI },
          { ...nodes[bestJ], branchLength: limbJ },
        ],
      };
      const remainingIdx = nodes
        .map((_, idx) => idx)
        .filter((idx) => idx !== bestI && idx !== bestJ);
      const newDists = remainingIdx.map((k) =>
        Math.max(0, 0.5 * (D[bestI][k] + D[bestJ][k] - dIJ)),
      );

      const nextNodes = [...remainingIdx.map((idx) => nodes[idx]), merged];
      const m = nextNodes.length;
      const nextD: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
      for (let r = 0; r < remainingIdx.length; r++) {
        for (let c = r + 1; c < remainingIdx.length; c++) {
          nextD[r][c] = D[remainingIdx[r]][remainingIdx[c]];
          nextD[c][r] = nextD[r][c];
        }
        nextD[r][m - 1] = newDists[r];
        nextD[m - 1][r] = newDists[r];
      }
      nodes = nextNodes;
      D = nextD;
    }

    if (nodes.length === 2) {
      const half = Math.max(0, D[0][1] / 2);
      nodes = [
        {
          id: "root",
          branchLength: 0,
          children: [
            { ...nodes[0], branchLength: half },
            { ...nodes[1], branchLength: half },
          ],
        },
      ];
    }
  }

  const root = nodes[0];
  return {
    method,
    model,
    root,
    newick: `${serializeNewickNode(root)};`,
    distanceMatrix: distMatrix,
    labels,
  };
}

function escapeNewickLabel(label: string): string {
  const clean = label.trim().replace(/[\s():,;]+/g, "_");
  return clean || "seq";
}

function serializeNewickNode(node: PhyloNode): string {
  const len = Number.isFinite(node.branchLength) ? node.branchLength.toFixed(5) : "0";
  if (node.children.length === 0) {
    return `${escapeNewickLabel(node.name ?? node.id)}:${len}`;
  }
  const inner = node.children.map((c) => serializeNewickNode(c)).join(",");
  return `(${inner})${node.name ? escapeNewickLabel(node.name) : ""}:${len}`;
}

/**
 * Parse a standard Newick (`.nwk`) string into a `PhyloNode` tree.
 */
export function parseNewick(newick: string): PhyloNode {
  const src = newick.trim().replace(/;$/, "");
  let pos = 0;
  let autoId = 1;

  const parseSubtree = (): PhyloNode => {
    const children: PhyloNode[] = [];
    if (src[pos] === "(") {
      pos++; // skip '('
      while (pos < src.length) {
        children.push(parseSubtree());
        if (src[pos] === ",") {
          pos++;
        } else if (src[pos] === ")") {
          pos++;
          break;
        } else {
          break;
        }
      }
    }
    let label = "";
    while (pos < src.length && !":,();".includes(src[pos])) {
      label += src[pos++];
    }
    let branchLength = 0;
    if (src[pos] === ":") {
      pos++;
      let numStr = "";
      while (pos < src.length && !",();".includes(src[pos])) {
        numStr += src[pos++];
      }
      const parsed = Number.parseFloat(numStr);
      if (Number.isFinite(parsed)) branchLength = parsed;
    }
    return {
      id: label.trim() || `nwk-${autoId++}`,
      name: label.trim() || undefined,
      branchLength,
      children,
    };
  };

  return parseSubtree();
}
