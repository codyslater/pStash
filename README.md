# CrackGene

**The open-source (MIT), local-first, AI-agent-native molecular biology suite.**

CrackGene brings SnapGene-grade plasmid mapping, Potapov-calibrated Golden Gate assembly, Sanger `.ab1` + Plasmidsaurus Nanopore sequencing verification, CRISPR guide design, and 25+ file-format codecs into a fast, modern cross-platform workbench—with a first-class CLI (`crackgene`) and 27-tool MCP server (`crackgene-mcp`) built in from day one.

- **100% Free & Open Source (MIT)** — No per-seat licenses, no cloud lock-in, no paywalls.
- **Local-First & Git-Friendly** — Plain-text `.cgene.json` vaults plus native `git diff` on binary SnapGene `.dna` files (`crackgene git-init`).
- **Lossless SnapGene `.dna` Roundtrip** — Full Read + Write for `.dna`/`.rna`/`.prot`/`.ftrs` with verbatim preservation of unknown TLV blocks.
- **Built for Wet-Lab Scientists & AI Agents** — Deterministic `@crackgene/bio-core` math shared identically across Desktop, Web, CLI (`--json`), and MCP (`crackgene-mcp`) with live WebSocket canvas sync.

---

## Workbench Showcase

| Dark Studio Workbench | Light Print Workbench |
| :---: | :---: |
| ![CrackGene Dark Workbench](docs/screenshots/workbench-dark.png) | ![CrackGene Light Workbench](docs/screenshots/workbench-light.png) |
| **Golden Gate Wizard (Potapov Fidelity & 1-Click Domestication)** | **Sequencing Verification & Virtual Agarose Gel** |
| ![Golden Gate Wizard](docs/screenshots/golden-gate-wizard.png) | ![Sequencing Verification and Virtual Gel](docs/screenshots/verification-gel.png) |

---

## Core Capabilities

- **Interactive Plasmid Maps & Sequence Editor:** Retina Canvas 2D circular & linear maps, dual-strand sequence view with 6-frame translation, origin rotation, undo/redo, and publication Light/Dark SVG export.
- **Universal File Codecs (25+ Formats):** Full Read/Write for `.cgene.json`, SnapGene `.dna`/`.rna`/`.prot`/`.ftrs`, GenBank `.gb`/`.gbk`, ApE `.ape`, FASTA, EMBL, GFF3, and vendor CSV/TSV sheets; Full Read for `.ab1`, `.scf`, `.ztr`, `.fastq(.gz)`, `.xdna`, `.geneious`, Vector NTI `.ma4`, SBOL2/3, UniProt, GCG, and Clustal. See [Format Specification](docs/FORMAT_SPEC.md).
- **Restriction Digests & Virtual Agarose Gels:** 250+ curated REBASE enzymes with Dam/Dcm/CpG methylation blocking, Ferguson-plot non-linear mobility gels (0.5%–3.0% agarose, supercoiled/nicked circular DNA, NEB/Thermo ladders), and ASCII + SVG gel export.
- **Flagship Cloning Wizards:**
  - **Golden Gate (`BsaI`, `BsmBI`, `BbsI`, `Esp3I`, `SapI`, `PaqCI`):** Empirical Potapov/Pryor ligation fidelity heatmap, optimal overhang auto-selection, and **1-click silent domestication** with a strict 100% protein-identity assertion.
  - **Gibson / NEBuilder HiFi, Restriction/Ligation, In-Silico PCR, Q5 / QuikChange Site-Directed Mutagenesis** (including codon-aware `Y66H` notation), and **Combinatorial Batch Assembly** with 96-well IDT/Twist/GenScript primer ordering and NEB bench protocols.
  - **Interactive Cloning History DAG:** Full provenance tracking preserved across `.cgene.json` and SnapGene `.dna` History Trees.
- **Sanger & Plasmidsaurus Whole-Plasmid Verification:** Mott's quality trimming for `.ab1`/`.scf`/`.ztr` traces, circular origin-rotation & reverse-complement auto-orientation for Plasmidsaurus consensus FASTA and raw Nanopore FASTQ pileups, and automated CDS variant classification (`silent`, `missense`, `nonsense`, `in_frame_indel`, `frameshift`).
- **CRISPR & Multi-Organism Codon Optimization:** SpCas9, SaCas9, Cas12a, SpRY, and xCas9 design with Doench Rule Set 2 scoring, CBE/ABE base-editing windows, and `pX330_BbsI` / `lentiCRISPRv2_BsmBI` cloning oligos; deterministic codon optimization for *E. coli*, human, mouse, yeast, CHO, and insect avoiding forbidden restriction sites.
- **Zero-Friction Migration Wizard:** Import custom features, enzyme sets, oligos, preferences, constructs, and ELN notes from **SnapGene**, **Benchling**, **ApE**, and **Geneious Prime**. See [Migration Guide](docs/MIGRATION_GUIDE.md).
- **AI-Agent Platform:** First-class `crackgene` CLI (`--json`, `--sync`, `init-agent`, `git-init`) + 27-tool `crackgene-mcp` STDIO server for **Claude Code**, **Claude Desktop**, **OpenAI Codex**, and **Antigravity**. See [Agent Integration Guide](docs/AGENT_INTEGRATION.md).

---

## Competitive Comparison

| Capability | **CrackGene** | SnapGene | Benchling | ApE | Geneious Prime |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **License & Cost** | **MIT (Free)** | Commercial (~$700+/yr) | Commercial SaaS (Free academic tier) | Free (Closed) | Commercial (~$1,000+/yr) |
| **Local-First / Offline** | **Yes** | Yes | Cloud-only | Yes | Yes |
| **SnapGene `.dna` Lossless R/W** | **Yes (preserves unknown TLV)** | Native | Import/Export | Partial | Import/Export |
| **Potapov Golden Gate + 1-Click Domestication** | **Built-in** | Partial (no heatmap) | Partial | No | Plugin |
| **Sanger `.ab1` + Plasmidsaurus Nanopore Verify** | **Built-in (auto-rotate + frameshift)** | Sanger + Align | Sanger + Align | Basic | Yes |
| **Native CLI (`--json`) & Git `.dna` Diff Driver** | **Built-in** | No | REST API only | No | No |
| **MCP Server for AI Agents + Live Canvas Sync** | **27 Tools + WS Bridge** | No | No | No | No |
| **1-Click Lab Setup Migration (Features/Enzymes/ELN)** | **SnapGene, Benchling, ApE, Geneious** | Partial | Manual CSV | Manual | Partial |

---

## Quickstart

### 1. Install & Run the Web Workbench

```bash
git clone https://github.com/crackgene/crackgene.git
cd crackgene
npm install
npm run dev:web
```

Open the local URL printed by Vite (loaded out of the box with authentic **pUC19**, **pET28a-eGFP**, and **pX330-Cas9** starter plasmids).

### 2. Build the Native Desktop App (Tauri v2 — macOS & Windows)

Requires [Rust](https://rustup.rs/) + Tauri v2 prerequisites:

```bash
npm run build:web
# Development desktop window
npm run dev --workspace=@crackgene/desktop
# Production bundles
npm run build:mac --workspace=@crackgene/desktop          # macOS .app + .dmg
npm run build:mac:universal --workspace=@crackgene/desktop # Apple Silicon + Intel universal
npm run build:win --workspace=@crackgene/desktop          # Windows .msi + NSIS
```

### 3. Build & Use the `crackgene` CLI

```bash
npm run build:mcp
npm run build:cli

# Run directly or link globally (`npm link --workspace=@crackgene/cli`)
node packages/cli/dist/index.js starters --json
node packages/cli/dist/index.js init-agent --dir .
node packages/cli/dist/index.js git-init --dir .
```

### 4. Connect AI Agents via MCP (`crackgene-mcp`)

```json
{
  "mcpServers": {
    "crackgene": {
      "command": "crackgene",
      "args": ["mcp", "--vault", "."]
    }
  }
}
```

See [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md) for copy-paste configs for **Claude Code**, **Claude Desktop**, **OpenAI Codex**, and **Antigravity**.

---

## Architecture & Workspace Layout

```text
CrackGene/
├── packages/
│   ├── bio-data/      # @crackgene/bio-data — REBASE enzymes, common features, Potapov matrices, codon tables, DNA ladders, Doench RS2
│   ├── bio-core/      # @crackgene/bio-core — Pure-TS codecs, digests, gels, thermodynamics, cloning, Sanger/Nanopore verify, CRISPR, migration
│   ├── mcp-server/    # @crackgene/mcp-server — 27-tool STDIO MCP server, 3 resources, 2 prompts, live WS bridge
│   └── cli/           # @crackgene/cli — `crackgene` CLI (--json, --sync, ASCII gels, git-init, init-agent, migrate)
├── apps/
│   ├── web/           # @crackgene/web — React 19 + Tailwind CSS v4 + Retina Canvas 2D studio UI
│   └── desktop/       # @crackgene/desktop — Thin Tauri v2 native desktop shell + local WS bridge (:47821)
└── docs/              # Format spec, AI-agent setup guide, migration guide, and screenshots
```

---

## Testing & Verification

```bash
# Type-check every workspace
npm run typecheck

# Run full Vitest suite (datasets, codecs, thermodynamics, cloning, verification, CLI, MCP, UI)
npm test

# Run the 6 end-to-end wet-lab integration benchmarks directly
npx vitest run packages/bio-core/src/wetlab-e2e.test.ts
```

---

## Documentation

- **[File Format Specification](docs/FORMAT_SPEC.md)** — `.cgene.json` schema, SnapGene binary TLV packet layout & lossless preservation, and the 25+ format compatibility matrix.
- **[AI-Agent Integration Guide](docs/AGENT_INTEGRATION.md)** — Setup for Claude Code, Claude Desktop, OpenAI Codex, and Antigravity, full 27-tool MCP reference, CLI `--json`/`git-init`, and Live Canvas WebSocket bridge.
- **[Lab Migration Guide](docs/MIGRATION_GUIDE.md)** — Step-by-step switching from SnapGene, Benchling, ApE, and Geneious Prime via the 3-step GUI Wizard or `crackgene migrate`.

## License

MIT — see [LICENSE](LICENSE).
