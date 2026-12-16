# pVault AI-Agent Integration Guide

pVault is built from the ground up as an **AI-agent-native molecular biology platform**. LLMs are great at experimental design and reasoning, but unreliable at counting base coordinates, reverse-complementing long DNA strings, computing nearest-neighbor $T_m$, or checking reading frames.

pVault solves this by exposing its deterministic `@pvault/bio-core` engine through **three complementary interfaces**:

1. **First-class `pvault` CLI** (`--json`, `--sync`, `pvault install-agent`, `pvault init-agent`, `pvault git-init`) — fast, composable, zero-context-bloat shell pipelines.
2. **27-Tool `pvault-mcp` STDIO & Streamable HTTP Server** (plus 3 Vault Resources, 2 Guided Prompts, `/health`, and OpenAPI 3.1.0 `/openapi.json`) — typed, Zod-validated Model Context Protocol tools for local agents and ChatGPT Work / Web Connectors.
3. **Live Canvas WebSocket Bridge (`ws://127.0.0.1:47821`)** — non-blocking real-time sync so constructs created or verified by an agent appear immediately in pVault Desktop.

---

## 1. Prerequisites

Build the CLI and MCP server packages once from the repository root (or install globally once published):

```bash
npm install
npm run build:mcp
npm run build:cli

# Optional: link `pvault` and `pvault-mcp` onto your PATH
npm link --workspace=@pvault/mcp-server
npm link --workspace=@pvault/cli
```

Verify both binaries respond cleanly:

```bash
pvault --version
pvault starters --json
```

> **Tip:** If you prefer not to link globally, replace `"command": "pvault"` in any config below with `"command": "node"` and prepend `"/abs/path/to/pVault/packages/cli/dist/index.js"` (or `packages/mcp-server/dist/index.js`) to `"args"`.

---

## 2. 1-Click CLI Installer (`pvault install-agent`)

Instead of hand-editing JSON or TOML config files, run `pvault install-agent` to safely register pVault across your AI coding and lab assistants:

```bash
# Configure a single agent pointing at your plasmid vault
pvault install-agent claude-code --vault ~/LabVault
pvault install-agent claude-desktop --vault ~/LabVault
pvault install-agent claude-cowork --vault ~/LabVault
pvault install-agent antigravity --vault ~/LabVault
pvault install-agent codex --vault ~/LabVault

# Print ready-to-use Streamable HTTP + HTTPS tunnel steps for ChatGPT Work/Web
pvault install-agent chatgpt --vault ~/LabVault

# Configure all local agents at once + print ChatGPT Work instructions
pvault install-agent all --vault ~/LabVault

# Preview changes safely without modifying any files
pvault install-agent all --vault ~/LabVault --dry-run --json
```

**Safety guarantees:**
- **Non-destructive merging:** Existing top-level settings and unrelated MCP servers in JSON (`mcpServers`) and Codex TOML (`[mcp_servers.*]`) are preserved untouched.
- **Automatic `.bak` backups:** Before modifying any existing config file, pVault writes a `<config-file>.bak` backup copy.
- **Idempotent:** Re-running `pvault install-agent` updates only the `pvault` entry without duplicating keys or TOML sections.

| Target | Config File / Action |
| :--- | :--- |
| `claude-code` | Merges `mcpServers.pvault` into `~/.claude.json` |
| `claude-desktop` | Merges `mcpServers.pvault` into `claude_desktop_config.json` (macOS/Windows/Linux) |
| `claude-cowork` | Merges `mcpServers.pvault` into `claude_desktop_config.json` (shared with Claude Desktop) |
| `antigravity` | Merges `mcpServers.pvault` into `~/.gemini/antigravity/mcp_config.json` |
| `codex` | Merges `[mcp_servers.pvault]` + `[mcp_servers.pvault.env]` into `~/.codex/config.toml` |
| `chatgpt` | Prints `pvault mcp --http --port 47822` + HTTPS tunnel instructions for ChatGPT Work Connectors |
| `all` | Configures all local targets above and prints ChatGPT Work setup instructions |

---

## 3. Manual & Platform-Specific Agent Setup Guides

### 3.1 ChatGPT Work / Web Connectors (`pvault mcp --http`)

ChatGPT Work and Web Connectors connect to remote/local MCP servers over the official **Streamable HTTP MCP** transport (`POST/GET/DELETE /mcp`), while Custom GPT Actions can import pVault's **OpenAPI 3.1.0** schema (`/openapi.json`).

1. **Start the Streamable HTTP MCP server** (use `--token` or `PVAULT_MCP_TOKEN` whenever exposing via a tunnel):

```bash
# Local-only open bind on 127.0.0.1:47822
pvault mcp --http --port 47822 --vault ~/LabVault

# Token-protected server (recommended before tunneling to ChatGPT Work/Web)
pvault mcp --http --port 47822 --vault ~/LabVault --token "$PVAULT_MCP_TOKEN"

# Equivalent direct pvault-mcp binary invocation
pvault-mcp --http --port 47822 --host 127.0.0.1 --vault ~/LabVault --token "$PVAULT_MCP_TOKEN"
```

Endpoints exposed by the HTTP server:
- `POST` / `GET` / `DELETE /mcp` — Official `@modelcontextprotocol/sdk` `StreamableHTTPServerTransport` with `Mcp-Session-Id` session management (30-min idle TTL, 64 concurrent session cap), strict localhost-only `Origin` / `Host` validation (no wildcard `*` CORS), and Bearer token authentication (`401` on unauthorized calls; auto-generated and required automatically when binding non-loopback or passing `--auth`).
- `GET /health` — Health & transport status JSON (`{ status: "ok", name: "pvault-mcp", version: "0.1.0", transport: "streamable-http", tools: 27, mcpEndpoint: "/mcp" }`).
- `GET /openapi.json` — OpenAPI 3.1.0 schema documenting pVault's cloning, inspection, digest, and verification capabilities.

2. **Expose an HTTPS URL** for ChatGPT Work / Web Connectors:

```bash
# Option A: Cloudflare Quick Tunnel (zero signup)
cloudflared tunnel --url http://127.0.0.1:47822

# Option B: ngrok
ngrok http 47822
```

3. **Register in ChatGPT**:
   - **ChatGPT Work / Web MCP Connector:** Go to **Settings → Apps & Connectors → Create** (Developer Mode), set the MCP Server URL to `https://<your-tunnel-domain>/mcp`, and supply your Bearer token if `--token` is enabled.
   - **ChatGPT Custom GPT Actions:** Import `https://<your-tunnel-domain>/openapi.json` in the GPT Action schema editor.

---

### 3.2 Claude Code

Run `pvault install-agent claude-code --vault /path/to/your/lab-vault`, or register manually via the Claude CLI:

```bash
# Register STDIO MCP server pointing at your plasmid vault
claude mcp add pvault -- pvault mcp --vault /path/to/your/lab-vault

# Also generate compact SKILL.md + AGENTS.md CLI/MCP cheat-sheets in your project
pvault init-agent --dir .
```

Or commit a project-level `.mcp.json`:

```json
{
  "mcpServers": {
    "pvault": {
      "command": "pvault",
      "args": ["mcp", "--vault", "."],
      "env": {
        "PVAULT_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

---

### 3.3 Claude Desktop & Claude Cowork

Claude Desktop and **Claude Cowork** share the same `claude_desktop_config.json` MCP configuration.

Run the 1-click installer:

```bash
pvault install-agent claude-desktop --vault /Users/you/LabVault
# Equivalent alias for Claude Cowork:
pvault install-agent claude-cowork --vault /Users/you/LabVault
```

Or manually add `pvault` to your Claude Desktop / Cowork config file:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "pvault": {
      "command": "pvault",
      "args": ["mcp", "--vault", "/Users/you/LabVault"],
      "env": {
        "PVAULT_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

Restart Claude Desktop / Cowork. You will see all **27 pVault tools**, **3 vault resources**, and **2 cloning/verification prompts** registered under the `pvault` server.

---

### 3.4 OpenAI Codex

Run `pvault install-agent codex --vault /Users/you/LabVault`, or manually add the MCP server to `~/.codex/config.toml`:

```toml
[mcp_servers.pvault]
command = "pvault"
args = ["mcp", "--vault", "."]

[mcp_servers.pvault.env]
PVAULT_WS_URL = "ws://127.0.0.1:47821"
```

Generate `AGENTS.md` in your cloning repository so Codex automatically uses `pvault ... --json` for shell tasks and `pvault-mcp` for vault operations:

```bash
pvault init-agent --dir .
```

---

### 3.5 Antigravity

Run `pvault install-agent antigravity --vault /Users/you/LabVault`, or manually add pVault to `~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "pvault": {
      "command": "pvault",
      "args": ["mcp", "--vault", "/Users/you/LabVault"],
      "env": {
        "PVAULT_WS_URL": "ws://127.0.0.1:47821"
      }
    }
  }
}
```

Generate `SKILL.md` in your workspace (or global skills folder) so Antigravity discovers the full CLI + MCP reference automatically:

```bash
pvault init-agent --dir .
```

---

## 4. First-Class `pvault` CLI Reference

All analysis, cloning, verification, migration, and setup commands support `--json` for deterministic machine-readable output (including structured `{ ok: false, error }` payloads on parse/validation errors) and `--sync` (where applicable) to push live updates into pVault Desktop. (`textconv` outputs plain text for Git diff drivers, and `mcp` runs the STDIO/HTTP server transport.)

### Core Commands

```bash
# Inspect topology, length, GC%, features, ORFs, and unique cutters
pvault inspect pET28a-eGFP.dna --json

# Lossless format conversion & publication-ready vector SVG maps
pvault convert pUC19.dna -o pUC19.gb
pvault convert pUC19.dna -o pUC19_map.svg --theme light

# Auto-annotate plasmid against pVault + migrated custom features
pvault annotate unknown_insert.fasta --save --json

# Virtual digest + Ferguson-plot ASCII agarose gel
pvault digest pUC19.dna -e EcoRI,HindIII --gel --agarose 1.2 --json

# 1-click silent domestication (100% protein identity guaranteed)
pvault domesticate insert.gb -e BsaI --organism ecoli -o insert_dom.pvault.json --json

# Golden Gate assembly w/ Potapov fidelity, auto-domestication, IDT CSV & NEB protocol
pvault clone goldengate pUC19.dna prom.gb insert.gb -e BsaI \
  -o assembled.dna --primers-csv idt_primers.csv --protocol bench.md --sync --json

# Gibson / NEBuilder HiFi, Restriction/Ligation, PCR, Q5 SDM, and Combinatorial Batch
pvault clone gibson vector.dna insert1.gb insert2.gb -o product.pvault.json --json
pvault clone restriction vector.dna insert.gb -e EcoRI,HindIII -o product.dna --json
pvault clone pcr template.dna --fwd ATGGTGAGCAAGGGC --rev TTACTTGTACAGCTC -o amplicon.fa --json
pvault clone sdm pET28a-eGFP.dna --feature eGFP --mutation Y66H -o pET28a-eBFP.dna --json
pvault clone batch backbone.dna --slot prom=pT7,pTac --slot goi=gfp,rfp -o ./lib --primers-csv plate.csv --json

# Q5/Phusion/Taq primer design, SantaLucia+Owczarzy Tm/dimers, vendor order sheets
pvault primers design pET28a-eGFP.dna --feature eGFP --polymerase q5 --json
pvault primers check ATGGTGAGCAAGGGCGAG TTACTTGTACAGCTCGTCC --polymerase q5 --json
pvault primers order assembled.dna --format idt_bulk_csv --json

# Sanger .ab1 and Plasmidsaurus Nanopore verification (CI exit code: 0 = pass, 1 = mismatch)
pvault verify pET28a-eBFP.dna clone1_fwd.ab1 clone1_rev.ab1 --json
pvault verify pET28a-eBFP.dna plasmidsaurus_consensus.fasta --json

# CRISPR SpCas9/Cas12a Doench RS2 guide design & human/E. coli codon optimization
pvault crispr pET28a-eGFP.dna --cas SpCas9 --feature eGFP --top 10 --json
pvault codon-opt eGFP.fasta --organism human --avoid BsaI,BsmBI,EcoRI -o hOpt_eGFP.fa --json

# Circular-aware semantic DNA, amino-acid, and feature diff
pvault diff pET28a-eGFP.dna pET28a-eBFP.dna --json

# Batch migrate from SnapGene, Benchling, ApE, or Geneious
pvault migrate --from snapgene --auto-detect --vault ~/LabVault --sync --json
```

### Git Diff Driver for Binary SnapGene `.dna` Files (`pvault git-init`)

Standard `git diff` treats SnapGene `.dna`/`.rna`/`.prot` files as opaque binary blobs. Run `pvault git-init` once inside any Git-backed plasmid vault:

```bash
pvault git-init --dir .
```

This automatically:
1. Appends `*.dna diff=snapgene`, `*.rna diff=snapgene`, and `*.prot diff=snapgene` to `.gitattributes`.
2. Sets `git config diff.snapgene.textconv "pvault textconv"` and `diff.snapgene.cachetextconv true`.

From then on, `git diff` and `git log -p` show clean, human- and agent-readable diffs of features, coordinates, topology, GC%, and sequence lines across binary `.dna` commits!

---

## 5. Complete 27-Tool `pvault-mcp` Reference

All 27 tools in [`packages/mcp-server/src/tools/register-tools.ts`](../packages/mcp-server/src/tools/register-tools.ts) accept strict Zod-validated JSON arguments and return structured JSON payloads.

### Vault & Construct Management (6 tools)
| Tool | Purpose |
| :--- | :--- |
| `vault_list_constructs` | List `.pvault.json`, `.dna`, `.gb`, `.ape`, `.fa`, `.embl`, `.gff3` constructs with folder, tag, and text filters. |
| `construct_get` | Load a construct by name, ID, or path (with optional sequence slice `[start, end)`). |
| `construct_create` | Create and save a canonical DNA/RNA/protein construct with optional auto-annotation. |
| `construct_edit_sequence` | Circular-aware feature-preserving `insert`, `delete`, `replace`, or `rotate_origin`. |
| `construct_search_motif` | IUPAC, regex, or 6-frame translated protein motif search with circular wrap-around and mismatch tolerance. |
| `construct_export` | Export to `.dna`, `.rna`, `.prot`, `.gb`, `.ape`, `.fa`, `.embl`, `.gff3`, `.pvault.json`, or Light/Dark publication `.svg`. |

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
| `clone_golden_gate` | Multi-part Type IIS Golden Gate (`BsaI`/`BsmBI`/`BbsI`/`Esp3I`/`SapI`/`PaqCI`) with Potapov fidelity scoring & auto-domestication. |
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
  - `pvault://vault/constructs` — Live JSON index of all constructs in the vault.
  - `pvault://vault/oligos` — Saved vault oligo/primer library.
  - `pvault://vault/preferences` — Active vault preferences, custom feature count, and enzyme sets.
- **Prompts:**
  - `design_golden_gate_cloning` — Guided Golden Gate + domestication + digest-verification workflow.
  - `verify_sequencing_run` — Guided Sanger `.ab1` or Nanopore verification + plain-English reporting workflow.

---

## 6. Live Canvas WebSocket Bridge (`ws://127.0.0.1:47821`)

When pVault Desktop is open, it runs a local-only WebSocket server on `ws://127.0.0.1:47821`. Both `pvault-mcp` and `pvault ... --sync` emit non-blocking JSON sync events so scientists can watch AI-designed plasmids appear live on the circular plasmid map:

| Event Type | Trigger |
| :--- | :--- |
| `construct.created` | `construct_create`, `clone_*`, `mutagenesis_design`, `sequence_domesticate` |
| `construct.updated` | `construct_edit_sequence`, `construct_auto_annotate`, `codon_optimize` |
| `construct.opened` | `pvault open <file>` (focuses/opens the file in Desktop) |
| `verification.completed` | `verify_sanger_ab1`, `verify_whole_plasmid`, `pvault verify --sync` |
| `migration.completed` | `vault_migrate_import`, `pvault migrate --sync` |

### Vault Containment & Environment Variables
- **Strict vault containment (default):** By default, `pvault-mcp` restricts all reads, exports, traces, sequencing reads, and migrations to `--vault` (blocking path traversal and symlink escapes). Pass `--allow-external-paths` only if you explicitly want MCP tools to access files outside the vault.
- `PVAULT_VAULT`: Default vault directory for `pvault-mcp` and `pvault install-agent` when `--vault` is omitted.
- `PVAULT_MCP_TOKEN`: Bearer token for Streamable HTTP MCP (`pvault mcp --http` / `pvault-mcp --http`).
- `PVAULT_WS_URL`: Override desktop bridge address (default: `ws://127.0.0.1:47821`).
- `PVAULT_DISABLE_SYNC=1`: Disable WebSocket emission completely (e.g., in headless CI pipelines).

> **Zero-Overhead Guarantee:** If pVault Desktop is closed, WebSocket connection attempts time out in ≤250 ms and fail silently—CLI and MCP tool calls never block or throw errors.
