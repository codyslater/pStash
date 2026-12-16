<div align="center">

<img src="docs/assets/pstash-icon.svg" alt="pStash Logo" width="112" height="112" />

<h1>pStash</h1>

<p><strong>The open-source, local-first, AI-agent-native molecular biology workbench.</strong></p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-6D28D9?style=flat-square" alt="MIT License" /></a>
  <a href="https://github.com/jameshyojaelee/pStash/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows-0D9488?style=flat-square" alt="macOS and Windows Desktop" /></a>
  <a href="docs/FORMAT_SPEC.md"><img src="https://img.shields.io/badge/Codecs-25%2B%20Bio%20Formats-4F46E5?style=flat-square" alt="25+ Bio Formats" /></a>
  <a href="docs/AGENT_INTEGRATION.md"><img src="https://img.shields.io/badge/MCP%20Server-35%20Tools-059669?style=flat-square" alt="35-Tool MCP Server" /></a>
</p>

<br />

<!-- Primary Download & Install Actions -->
<p>
  <a href="https://github.com/jameshyojaelee/pStash/releases/latest">
    <img src="docs/assets/btn-macos.svg" alt="Download for macOS (Apple Silicon & Intel .dmg)" height="54" />
  </a>
  &nbsp;
  <a href="https://github.com/jameshyojaelee/pStash/releases/latest">
    <img src="docs/assets/btn-windows.svg" alt="Download for Windows (.msi / .exe)" height="54" />
  </a>
</p>
<p>
  <a href="#cli-and-ai-agents">
    <img src="docs/assets/btn-cli.svg" alt="Install CLI & 35-Tool MCP Server" height="50" />
  </a>
  &nbsp;
  <a href="#quickstart">
    <img src="docs/assets/btn-web.svg" alt="Run Web Workbench Locally" height="50" />
  </a>
</p>

<br />

<!-- Hero Commercial Launch Animation -->
<a href="https://github.com/jameshyojaelee/pStash/releases/latest">
  <img src="docs/assets/pstash-hero.gif" alt="pStash Commercial Launch Reel — Plasmid Design, Dark & Light Workbench, Golden Gate Ligation & Potapov Fidelity, Sanger Chromatograms, Virtual Agarose Gel & 35-Tool MCP Server" width="900" />
</a>

<p><sub><em>Circular plasmid maps &amp; 3D DNA design · Dark Studio &amp; Light Print · Type IIS Golden Gate &amp; Potapov fidelity · Sanger .ab1 &amp; Nanopore QC · Virtual agarose gels · CLI &amp; 35-tool MCP server</em></sub></p>

</div>

---

**pStash** brings publication-grade plasmid mapping, Potapov-calibrated Golden Gate assembly, Sanger `.ab1` + Plasmidsaurus Nanopore sequencing verification, CRISPR guide design, and 25+ file-format codecs into a fast, modern cross-platform desktop & web suite—with a first-class CLI (`pstash`) and 35-tool MCP server (`pstash-mcp`) built in from day one.

- **100% Free & Open Source (MIT)** — No per-seat licenses, no cloud lock-in, no paywalls.
- **Local-First & Git-Friendly** — Plain-text `.pstash.json` vaults plus native `git diff` on binary SnapGene `.dna` files (`pstash git-init`).
- **Lossless SnapGene `.dna` Roundtrip** — Full Read + Write for `.dna`/`.rna`/`.prot`/`.ftrs` with verbatim preservation of unknown TLV blocks.
- **Built for Wet-Lab Scientists & AI Agents** — Deterministic `@pstash/bio-core` math shared identically across Desktop, Web, CLI (`--json`), and MCP (`pstash-mcp`) with live WebSocket canvas sync.

---

## Quickstart

### Option 1 — Download Native Desktop App (Recommended)

Grab the latest prebuilt installer from [**GitHub Releases**](https://github.com/jameshyojaelee/pStash/releases/latest):

| Platform | Installer | Architecture |
| :--- | :--- | :--- |
| **macOS** | `pStash_*.dmg` | Universal (Apple Silicon + Intel, macOS 12+) |
| **Windows** | `pStash_*_x64.msi` / `.exe` | 64-bit Windows 10 & 11 |

### Option 2 — Run the Web Workbench from Source

```bash
git clone https://github.com/jameshyojaelee/pStash.git
cd pStash
npm install
npm run dev:web
```

Open the local URL printed by Vite—loaded out of the box with authentic **pUC19**, **pET28a-eGFP**, and **pX330-Cas9** starter plasmids.

### Option 3 — Build the Native Desktop App Locally (Tauri v2)

Requires [Rust](https://rustup.rs/) + Tauri v2 prerequisites:

```bash
npm run build:web
# Development desktop window
npm run dev --workspace=@pstash/desktop
# Production bundles
npm run build:mac --workspace=@pstash/desktop           # macOS .app + .dmg
npm run build:mac:universal --workspace=@pstash/desktop # Apple Silicon + Intel universal
npm run build:win --workspace=@pstash/desktop           # Windows .msi + NSIS
```

<a id="cli-and-ai-agents"></a>

### Option 4 — CLI (`pstash`) & AI Agents (`pstash-mcp`)

```bash
npm run build:mcp
npm run build:cli
npm link --workspace=@pstash/cli

# Inspect starter plasmids, scaffold AI agent rules, or install Git .dna diff driver
pstash starters --json
pstash init-agent --dir .
pstash git-init --dir .
```

Connect **Claude Code**, **Claude Desktop**, **OpenAI Codex**, or **Antigravity** via MCP:

```json
{
  "mcpServers": {
    "pstash": {
      "command": "pstash",
      "args": ["mcp", "--vault", "."]
    }
  }
}
```

See [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md) for 1-click setup (`pstash install-agent`) and copy-paste configs.

---

## Workbench Showcase

| Dark Studio Workbench | Light Print Workbench |
| :---: | :---: |
| ![pStash Dark Workbench](docs/screenshots/workbench-dark.png) | ![pStash Light Workbench](docs/screenshots/workbench-light.png) |
| **Golden Gate Wizard (Potapov Fidelity & 1-Click Domestication)** | **Sequencing Verification & Virtual Agarose Gel** |
| ![Golden Gate Wizard](docs/screenshots/golden-gate-wizard.png) | ![Sequencing Verification and Virtual Gel](docs/screenshots/verification-gel.png) |

---

## Core Capabilities

- **Interactive Plasmid Maps & Sequence Editor:** Retina Canvas 2D circular & linear maps, dual-strand sequence view with 6-frame translation, origin rotation, undo/redo, and publication Light/Dark SVG export.
- **Universal File Codecs (25+ Formats):** Full Read/Write for `.pstash.json`, SnapGene `.dna`/`.rna`/`.prot`/`.ftrs`, GenBank `.gb`/`.gbk`, ApE `.ape`, FASTA, EMBL, GFF3, and vendor CSV/TSV sheets; Full Read for `.ab1`, `.scf`, `.ztr`, `.fastq(.gz)`, `.xdna`, `.geneious`, Vector NTI `.ma4`, SBOL2/3, UniProt, GCG, and Clustal. See [Format Specification](docs/FORMAT_SPEC.md).
- **Restriction Digests & Virtual Agarose Gels:** 250+ curated REBASE enzymes with Dam/Dcm/CpG methylation blocking, Ferguson-plot non-linear mobility gels (0.5%–3.0% agarose, supercoiled/nicked circular DNA, NEB/Thermo ladders), and ASCII + SVG gel export.
- **Flagship Cloning Wizards:**
  - **Golden Gate (`BsaI`, `BsmBI`, `BbsI`, `Esp3I`, `SapI`, `PaqCI`):** Empirical Potapov/Pryor ligation fidelity heatmap, optimal overhang auto-selection, and **1-click silent domestication** with a strict 100% protein-identity assertion.
  - **Gibson / NEBuilder HiFi, Restriction/Ligation, In-Silico PCR, Q5 / QuikChange Site-Directed Mutagenesis** (including codon-aware `Y66H` notation), and **Combinatorial Batch Assembly** with 96-well IDT/Twist/GenScript primer ordering and NEB bench protocols.
  - **Interactive Cloning History DAG:** Full provenance tracking preserved across `.pstash.json` and SnapGene `.dna` History Trees.
- **Sanger & Plasmidsaurus Whole-Plasmid Verification:** Mott's quality trimming for `.ab1`/`.scf`/`.ztr` traces, circular origin-rotation & reverse-complement auto-orientation for Plasmidsaurus consensus FASTA and raw Nanopore FASTQ pileups, and automated CDS variant classification (`silent`, `missense`, `nonsense`, `in_frame_indel`, `frameshift`).
- **CRISPR & Multi-Organism Codon Optimization:** SpCas9, SaCas9, Cas12a, SpRY, and xCas9 design with Doench Rule Set 2 scoring, CBE/ABE base-editing windows, and `pX330_BbsI` / `lentiCRISPRv2_BsmBI` cloning oligos; deterministic codon optimization for *E. coli*, human, mouse, yeast, CHO, and insect avoiding forbidden restriction sites.
- **Zero-Friction Migration Wizard:** Import custom features, enzyme sets, oligos, preferences, constructs, and ELN notes from **SnapGene**, **Benchling**, **ApE**, and **Geneious Prime**. See [Migration Guide](docs/MIGRATION_GUIDE.md).
- **AI-Agent Platform:** First-class `pstash` CLI (`--json`, `--sync`, `init-agent`, `git-init`) + 35-tool `pstash-mcp` STDIO & HTTP server for **Claude Code**, **Claude Desktop**, **OpenAI Codex**, **ChatGPT**, and **Antigravity**. See [Agent Integration Guide](docs/AGENT_INTEGRATION.md).

---

## Competitive Comparison

| Capability | **pStash** | SnapGene | Benchling | ApE | Geneious Prime |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **License & Cost** | **MIT (Free)** | Commercial (~$700+/yr) | Commercial SaaS (Free academic tier) | Free (Closed) | Commercial (~$1,000+/yr) |
| **Local-First / Offline** | **Yes** | Yes | Cloud-only | Yes | Yes |
| **SnapGene `.dna` Lossless R/W** | **Yes (preserves unknown TLV)** | Native | Import/Export | Partial | Import/Export |
| **Potapov Golden Gate + 1-Click Domestication** | **Built-in** | Partial (no heatmap) | Partial | No | Plugin |
| **Sanger `.ab1` + Plasmidsaurus Nanopore Verify** | **Built-in (auto-rotate + frameshift)** | Sanger + Align | Sanger + Align | Basic | Yes |
| **Native CLI (`--json`) & Git `.dna` Diff Driver** | **Built-in** | No | REST API only | No | No |
| **MCP Server for AI Agents + Live Canvas Sync** | **35 Tools + WS Bridge** | No | No | No | No |
| **1-Click Lab Setup Migration (Features/Enzymes/ELN)** | **SnapGene, Benchling, ApE, Geneious** | Partial | Manual CSV | Manual | Partial |

---

## Architecture & Workspace Layout

```text
pStash/
├── packages/
│   ├── bio-data/      # @pstash/bio-data — REBASE enzymes, common features, Potapov matrices, codon tables, DNA ladders, Doench RS2
│   ├── bio-core/      # @pstash/bio-core — Pure-TS codecs, digests, gels, thermodynamics, cloning, Sanger/Nanopore verify, CRISPR, migration
│   ├── mcp-server/    # @pstash/mcp-server — 35-tool STDIO/HTTP MCP server, 3 resources, 2 prompts, live WS bridge
│   └── cli/           # @pstash/cli — `pstash` CLI (--json, --sync, ASCII gels, git-init, init-agent, install-agent, migrate)
├── apps/
│   ├── web/           # @pstash/web — React 19 + Tailwind CSS v4 + Retina Canvas 2D studio UI
│   └── desktop/       # @pstash/desktop — Thin Tauri v2 native desktop shell + local WS bridge (:47821)
└── docs/              # Format spec, AI-agent setup guide, migration guide, hero assets & screenshots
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

# Run Playwright browser E2E suite
npx playwright test
```

---

## Documentation

- **[File Format Specification](docs/FORMAT_SPEC.md)** — `.pstash.json` schema, SnapGene binary TLV packet layout & lossless preservation, and the 25+ format compatibility matrix.
- **[AI-Agent Integration Guide](docs/AGENT_INTEGRATION.md)** — Setup for Claude Code, Claude Desktop, OpenAI Codex, ChatGPT, and Antigravity, full 35-tool MCP reference, CLI `--json`/`git-init`, and Live Canvas WebSocket bridge.
- **[Lab Migration Guide](docs/MIGRATION_GUIDE.md)** — Step-by-step switching from SnapGene, Benchling, ApE, and Geneious Prime via the 3-step GUI Wizard or `pstash migrate`.

## License

MIT — see [LICENSE](LICENSE).
