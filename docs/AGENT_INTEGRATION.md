# CrackGene AI-Agent Integration Guide

CrackGene is built from the ground up as an **AI-agent-native molecular biology platform**. LLMs are great at experimental design and reasoning, but unreliable at counting base coordinates, reverse-complementing long DNA strings, computing nearest-neighbor $T_m$, or checking reading frames.

CrackGene solves this by exposing its deterministic `@crackgene/bio-core` engine through **two complementary interfaces**:

1. **First-class `crackgene` CLI** (`--json`, `--sync`, `crackgene init-agent`, `crackgene git-init`) — fast, composable, zero-context-bloat shell pipelines.
2. **27-Tool `crackgene-mcp` STDIO Server** (plus 3 Vault Resources and 2 Guided Prompts) — typed, Zod-validated Model Context Protocol tools for autonomous design & verification.
3. **Live Canvas WebSocket Bridge (`ws://127.0.0.1:47821`)** — non-blocking real-time sync so constructs created or verified by an agent appear immediately in CrackGene Desktop.

---

## 1. Prerequisites

Build the CLI and MCP server packages once from the repository root (or install globally once published):

```bash
npm install
npm run build:mcp
npm run build:cli

# Optional: link `crackgene` and `crackgene-mcp` onto your PATH
npm link --workspace=@crackgene/mcp-server
npm link --workspace=@crackgene/cli
```

Verify both binaries respond cleanly:

```bash
crackgene --version
crackgene starters --json
```

> **Tip:** If you prefer not to link globally, replace `"command": "crackgene"` in any config below with `"command": "node"` and prepend `"/abs/path/to/CrackGene/packages/cli/dist/index.js"` (or `packages/mcp-server/dist/index.js`) to `"args"`.

---

## 2. Copy-Paste Agent Setup Guides

### 2.1 Claude Code

Add the CrackGene MCP server to your workspace or user scope:

```bash
# Register STDIO MCP server pointing at your plasmid vault
claude mcp add crackgene -- crackgene mcp --vault /path/to/your/lab-vault

# Also generate compact SKILL.md + AGENTS.md CLI/MCP cheat-sheets in your project
crackgene init-agent --dir .
```

Or commit a project-level `.mcp.json`:

```json
{
  "mcpServers": {
    "crackgene": {
      "command": "crackgene",
      "args": ["mcp", "--vault", "."],
      "env": {
        "CRACKGENE_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

---

### 2.2 Claude Desktop

Add `crackgene` to your Claude Desktop config file:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "crackgene": {
      "command": "crackgene-mcp",
      "args": ["--vault", "/Users/you/LabVault"],
      "env": {
        "CRACKGENE_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

Restart Claude Desktop. You will see all **27 CrackGene tools**, **3 vault resources**, and **2 cloning/verification prompts** registered under the `crackgene` server.

---

### 2.3 OpenAI Codex

1. Add the MCP server to `~/.codex/config.toml`:

```toml
[mcp_servers.crackgene]
command = "crackgene"
args = ["mcp", "--vault", "."]

[mcp_servers.crackgene.env]
CRACKGENE_WS_URL = "ws://127.0.0.1:47821"
```

2. Generate `AGENTS.md` in your cloning repository so Codex automatically uses `crackgene ... --json` for shell tasks and `crackgene-mcp` for vault operations:

```bash
crackgene init-agent --dir .
```

---

### 2.4 Antigravity

1. Add CrackGene to your Antigravity MCP configuration (`mcp_config.json`):

```json
{
  "mcpServers": {
    "crackgene": {
      "command": "crackgene",
      "args": ["mcp", "--vault", "/Users/you/LabVault"],
      "env": {
        "CRACKGENE_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

2. Generate `SKILL.md` in your workspace (or global skills folder) so Antigravity discovers the full CLI + MCP reference automatically:

```bash
crackgene init-agent --dir .
```

---

## 3. First-Class `crackgene` CLI Reference

Every command supports `--json` for deterministic machine-readable output and `--sync` (where applicable) to push live updates into CrackGene Desktop.

### Core Commands

```bash
# Inspect topology, length, GC%, features, ORFs, and unique cutters
crackgene inspect pET28a-eGFP.dna --json

# Lossless format conversion & publication-ready vector SVG maps
crackgene convert pUC19.dna -o pUC19.gb
crackgene convert pUC19.dna -o pUC19_map.svg --theme light

# Auto-annotate plasmid against CrackGene + migrated custom features
crackgene annotate unknown_insert.fasta --save --json

# Virtual digest + Ferguson-plot ASCII agarose gel
crackgene digest pUC19.dna -e EcoRI,HindIII --gel --agarose 1.2 --json

# 1-click silent domestication (100% protein identity guaranteed)
crackgene domesticate insert.gb -e BsaI --organism ecoli -o insert_dom.cgene.json --json

# Golden Gate assembly w/ Potapov fidelity, auto-domestication, IDT CSV & NEB protocol
crackgene clone goldengate pUC19.dna prom.gb insert.gb -e BsaI \
  -o assembled.dna --primers-csv idt_primers.csv --protocol bench.md --sync --json

# Gibson / NEBuilder HiFi, Restriction/Ligation, PCR, Q5 SDM, and Combinatorial Batch
crackgene clone gibson vector.dna insert1.gb insert2.gb -o product.cgene.json --json
crackgene clone restriction vector.dna insert.gb -e EcoRI,HindIII -o product.dna --json
crackgene clone pcr template.dna --fwd ATGGTGAGCAAGGGC --rev TTACTTGTACAGCTC -o amplicon.fa --json
crackgene clone sdm pET28a-eGFP.dna --feature eGFP --mutation Y66H -o pET28a-eBFP.dna --json
crackgene clone batch backbone.dna --slot prom=pT7,pTac --slot goi=gfp,rfp -o ./lib --primers-csv plate.csv --json

# Q5/Phusion/Taq primer design, SantaLucia+Owczarzy Tm/dimers, vendor order sheets
crackgene primers design pET28a-eGFP.dna --feature eGFP --polymerase q5 --json
crackgene primers check ATGGTGAGCAAGGGCGAG TTACTTGTACAGCTCGTCC --polymerase q5 --json
crackgene primers order assembled.dna --format idt_bulk_csv --json

# Sanger .ab1 and Plasmidsaurus Nanopore verification (CI exit code: 0 = pass, 1 = mismatch)
crackgene verify pET28a-eBFP.dna clone1_fwd.ab1 clone1_rev.ab1 --json
crackgene verify pET28a-eBFP.dna plasmidsaurus_consensus.fasta --json

# CRISPR SpCas9/Cas12a Doench RS2 guide design & human/E. coli codon optimization
crackgene crispr pET28a-eGFP.dna --cas SpCas9 --feature eGFP --top 10 --json
crackgene codon-opt eGFP.fasta --organism human --avoid BsaI,BsmBI,EcoRI -o hOpt_eGFP.fa --json

# Circular-aware semantic DNA, amino-acid, and feature diff
crackgene diff pET28a-eGFP.dna pET28a-eBFP.dna --json

# Batch migrate from SnapGene, Benchling, ApE, or Geneious
crackgene migrate --from snapgene --auto-detect --vault ~/LabVault --sync --json
```

### Git Diff Driver for Binary SnapGene `.dna` Files (`crackgene git-init`)

Standard `git diff` treats SnapGene `.dna`/`.rna`/`.prot` files as opaque binary blobs. Run `crackgene git-init` once inside any Git-backed plasmid vault:

```bash
crackgene git-init --dir .
```

This automatically:
1. Appends `*.dna diff=snapgene`, `*.rna diff=snapgene`, and `*.prot diff=snapgene` to `.gitattributes`.
2. Sets `git config diff.snapgene.textconv "crackgene textconv"` and `diff.snapgene.cachetextconv true`.

From then on, `git diff` and `git log -p` show clean, human- and agent-readable diffs of features, coordinates, topology, GC%, and sequence lines across binary `.dna` commits!

---

## 4. Complete 27-Tool `crackgene-mcp` Reference

All 27 tools in [`packages/mcp-server/src/tools/register-tools.ts`](../packages/mcp-server/src/tools/register-tools.ts) accept strict Zod-validated JSON arguments and return structured JSON payloads.

### Vault & Construct Management (6 tools)
| Tool | Purpose |
| :--- | :--- |
| `vault_list_constructs` | List `.cgene.json`, `.dna`, `.gb`, `.ape`, `.fa`, `.embl`, `.gff3` constructs with folder, tag, and text filters. |
| `construct_get` | Load a construct by name, ID, or path (with optional sequence slice `[start, end)`). |
| `construct_create` | Create and save a canonical DNA/RNA/protein construct with optional auto-annotation. |
| `construct_edit_sequence` | Circular-aware feature-preserving `insert`, `delete`, `replace`, or `rotate_origin`. |
| `construct_search_motif` | IUPAC, regex, or 6-frame translated protein motif search with circular wrap-around and mismatch tolerance. |
| `construct_export` | Export to `.dna`, `.rna`, `.prot`, `.gb`, `.ape`, `.fa`, `.embl`, `.gff3`, `.cgene.json`, or Light/Dark publication `.svg`. |

### Annotation, Digests, Gels & Protein Analysis (6 tools)
| Tool | Purpose |
| :--- | :--- |
| `construct_auto_annotate` | Auto-annotate against built-in common plasmid features plus migrated custom vault features. |
| `construct_find_orfs` | Circular-aware 6-frame ORF finder with configurable start codons and NCBI translation tables (1–33). |
| `construct_find_restriction_sites` | REBASE cut-site search with Dam/Dcm/CpG methylation blocking and unique-cutter filters. |
| `construct_simulate_digest` | Multi-enzyme in-silico digest returning fragment coordinates, overhang sequences, and GC%. |
| `construct_simulate_gel` | Multi-lane Ferguson-plot agarose gel simulation (0.5–3.0% agarose, commercial ladders, supercoiled/nicked DNA). |
| `protein_analyze` | Molecular weight (kDa), isoelectric point (pI), extinction coefficient ($\varepsilon_{280}$), GRAVY hydropathy, and instability index. |

### Cloning, Assembly & Thermodynamics (9 tools)
| Tool | Purpose |
| :--- | :--- |
| `clone_restriction_ligation` | Directional or single-enzyme restriction cloning with compatible overhang validation & history DAG. |
| `clone_gibson_assembly` | Multi-part seamless Gibson / NEBuilder HiFi assembly with overlap $T_m$ optimization and tailed primers. |
| `clone_golden_gate` | Multi-part Type IIS Golden Gate (`BsaI`/`BsmBI`/`BbsI`/`SapI`/`PaqCI`) with Potapov fidelity scoring & auto-domestication. |
| `sequence_domesticate` | Codon-aware silent elimination of internal restriction sites with 100% protein identity assertion. |
| `pcr_design_primers` | Q5/Phusion/Taq calibrated primer design with GC clamp, hairpin, and dimer screening. |
| `pcr_amplify` | Circular-aware in-silico PCR simulator supporting non-annealing 5' tails. |
| `mutagenesis_design` | Codon-aware SDM (e.g., `Y66H` on `eGFP`) using NEB Q5 back-to-back or QuikChange strategies. |
| `clone_combinatorial_batch` | Cartesian multi-slot library assembly (e.g., 4×4 constructs) with 96-well IDT plate layout (`A1`–`H12`). |
| `oligo_thermodynamics` | Nearest-neighbor SantaLucia + Owczarzy $T_m$, pair $T_a$, self-hairpin $\Delta G$, and hetero-dimer check. |

### Verification, CRISPR, Codon Optimization, Diff & Migration (6 tools)
| Tool | Purpose |
| :--- | :--- |
| `verify_sanger_ab1` | Mott quality trimming + circular auto-oriented alignment + CDS variant impact classification (silent/missense/nonsense/frameshift). |
| `verify_whole_plasmid` | Plasmidsaurus rotated/RC consensus FASTA and raw Nanopore FASTQ pileup verification with depth stats. |
| `crispr_design_guides` | SpCas9, SaCas9, Cas12a, SpRY, xCas9 guide ranking (Doench Rule Set 2), base-editing windows, and cloning oligos. |
| `codon_optimize` | Multi-organism (`ecoli`, `human`, `mouse`, `yeast`, `cho`, `insect`) optimization avoiding forbidden sites with 100% protein identity. |
| `construct_diff` | Circular-origin-aligned DNA, CDS amino acid, feature, and primer semantic diff. |
| `vault_migrate_import` | Batch import legacy SnapGene, Benchling, ApE, or Geneious files/ZIPs into the active vault. |

### MCP Resources (3) & Prompts (2)
- **Resources:**
  - `crackgene://vault/constructs` — Live JSON index of all constructs in the vault.
  - `crackgene://vault/oligos` — Saved vault oligo/primer library.
  - `crackgene://vault/preferences` — Active vault preferences, custom feature count, and enzyme sets.
- **Prompts:**
  - `design_golden_gate_cloning` — Guided Golden Gate + domestication + digest-verification workflow.
  - `verify_sequencing_run` — Guided Sanger `.ab1` or Nanopore verification + plain-English reporting workflow.

---

## 5. Live Canvas WebSocket Bridge (`ws://127.0.0.1:47821`)

When CrackGene Desktop is open, it runs a local-only WebSocket server on `ws://127.0.0.1:47821`. Both `crackgene-mcp` and `crackgene ... --sync` emit non-blocking JSON sync events so scientists can watch AI-designed plasmids appear live on the circular plasmid map:

| Event Type | Trigger |
| :--- | :--- |
| `construct.created` | `construct_create`, `clone_*`, `mutagenesis_design`, `codon_optimize` |
| `construct.updated` | `construct_edit_sequence`, `construct_auto_annotate`, `sequence_domesticate` |
| `construct.opened` | `crackgene open <file>` (focuses/opens the file in Desktop) |
| `verification.completed` | `verify_sanger_ab1`, `verify_whole_plasmid`, `crackgene verify --sync` |
| `migration.completed` | `vault_migrate_import`, `crackgene migrate --sync` |

### Environment Variables
- `CRACKGENE_VAULT`: Default vault directory for `crackgene-mcp` when `--vault` is omitted.
- `CRACKGENE_WS_URL`: Override desktop bridge address (default: `ws://127.0.0.1:47821`).
- `CRACKGENE_DISABLE_SYNC=1`: Disable WebSocket emission completely (e.g., in headless CI pipelines).

> **Zero-Overhead Guarantee:** If CrackGene Desktop is closed, WebSocket connection attempts time out in ≤250 ms and fail silently—CLI and MCP tool calls never block or throw errors.
