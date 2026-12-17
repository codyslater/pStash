# Switching to pStash — Zero-Friction Lab Migration Guide

Scientists rarely stay locked into expensive legacy plasmid tools because of the interface—they stay because of **years of accumulated custom features, enzyme freezer sets, oligo libraries, color schemes, plasmid folders, and ELN notes**.

pStash migrates **all of it** from **SnapGene**, **Benchling**, **ApE**, and **Geneious Prime** in minutes—either through the **3-Step GUI Migration Wizard** or via a single **`pstash migrate`** command.

---

## 1. What Gets Migrated

| Asset | SnapGene | Benchling | ApE | Geneious Prime | pStash Target |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Plasmids & Sequences** | `.dna`, `.rna`, `.prot`, Collections | `.zip` of `.gb`/`.fasta` | `.ape`, `.gb` | `.geneious`, `.gb`, `.fasta` | Vault constructs (`.pstash.json` + optional `originals/`) |
| **Custom Auto-Annotate Features** | `customCommonFeatures.ftrs` | Feature Library `.csv` | `Default_Features.txt` | — | `.pstash/custom-features.json` (used by `Auto-Annotate` immediately!) |
| **Custom Enzyme Sets** | `SnapGene.ini`, `.plist`, enzyme `.txt` | — | `Default_Enzymes.txt` | Enzyme `.txt`/`.csv` | `.pstash/enzyme-sets.json` (validated against REBASE) |
| **Oligo & Primer Libraries** | Primer `.csv`/`.tsv` + `.dna` primers | Oligos / Registry `.csv` | Primer `.txt`/`.fa` | Primer `.csv`/`.geneious` | `oligos.json` (with Q5/Phusion/Taq $T_m$) |
| **Display & Methylation Prefs** | `SnapGene.ini` / `.plist` | — | Tk/hex feature colors | Annotation colors | `.pstash/preferences.json` |
| **CRISPR Guides & Inventory** | — | CRISPR `.csv` & Registry `.csv` | — | — | `.pstash/crispr-guides.json` & `metadata.inventory` |
| **Lab Notes (ELN)** | — *(notes XML preserved on construct)* | HTML/MD Notebook `.zip` | — *(comments preserved on construct)* | — *(descriptions preserved on construct)* | `notes/*.md` with auto-linked `[[@PlasmidName]]` wiki-links |

---

## 2. Option A — 3-Step GUI Migration Wizard

Open the **1-Click Setup & Library Migration Wizard** in pStash Web or Desktop from **Settings → Migrate Library…** (or the Vault Explorer toolbar):

1. **Step 1 — `1. Source & Files`:**
   - Choose **Auto-Detect** (recommended), **SnapGene**, **Benchling**, **ApE**, or **Geneious Prime**.
   - In pStash Desktop, click **Auto-Detect Installed Paths** to probe standard OS settings directories (read-only, only on explicit click), or drag-and-drop folders, `.zip` exports, `.ftrs`, `.ini`, `.geneious`, and sequence files straight into the dropzone.
2. **Step 2 — `2. Dry-Run Preview`:**
   - Review exact counts for constructs, custom features, enzyme sets, oligos, preferences, CRISPR guides, and lab notes—plus any warnings (such as non-REBASE enzyme aliases) before a single file is written.
   - Select your duplicate **Conflict Policy**:
     - `rename` — keeps both existing and imported items with a `(imported N)` suffix.
     - `skip` — idempotent; leaves existing vault items untouched.
     - `overwrite` — replaces matching vault items with the incoming export.
   - Copy the equivalent `pstash migrate ...` CLI command if you want to script or share it with your lab.
3. **Step 3 — `3. Imported`:**
   - Click **Commit Migration**. Your constructs appear immediately in the Vault Explorer, migrated custom features are immediately active in **Auto-Annotate**, and Benchling notebook entries open in **Lab Notes** with clickable `[[@Construct]]` links.

---

## 3. Option B — `pstash migrate` CLI (Batch & Scriptable)

The CLI supports full OS auto-detection (`--auto-detect`), dry-run previews (`--dry-run`), category filtering (`--include`), strict `--json` output, and live desktop refresh (`--sync`).

```bash
pstash migrate [paths...] \
  --from <snapgene|benchling|ape|geneious|auto> \
  [--auto-detect] \
  [--vault <dir>] \
  [--include constructs,features,enzymes,oligos,prefs,crispr,notes] \
  [--conflict skip|rename|overwrite] \
  [--keep-original] \
  [--extract-primers] \
  [--dry-run] \
  [--sync] \
  [--json]
```

> **AI Agents:** You can also run the exact same migration engine from Claude, Codex, or Antigravity via the `vault_migrate_import` MCP tool.

---

## 4. Platform-Specific Migration Playbooks

### 4.1 Migrating from SnapGene

#### Verified OS Auto-Detected Paths
| OS | Preferences (`SnapGene.ini` / `.plist`) | Custom Features & App Support |
| :--- | :--- | :--- |
| **macOS** | `~/.config/GSLBiotech/SnapGene.ini`<br>`~/Library/Preferences/com.gslbiotech.SnapGene.plist`<br>`~/Library/Preferences/com.snapgene.SnapGene.plist` | `~/Library/Application Support/SnapGene/customCommonFeatures.ftrs`<br>`~/Library/Application Support/SnapGene/` |
| **Windows** | `%APPDATA%\GSLBiotech\SnapGene.ini` | `%APPDATA%\SnapGene\customCommonFeatures.ftrs`<br>`%APPDATA%\SnapGene\` |
| **Linux** | `~/.snapgene/SnapGene.ini`<br>`~/.config/GSLBiotech/SnapGene.ini` | `~/.local/share/SnapGene/customCommonFeatures.ftrs`<br>`~/.local/share/SnapGene/` |

#### Recommended Commands
```bash
# 1. Dry-run auto-detection of your local SnapGene features, enzyme sets & prefs
pstash migrate --from snapgene --auto-detect --dry-run

# 2. Import local SnapGene setup + your lab's SnapGene Collection folder + exported enzyme .txt
pstash migrate --from snapgene --auto-detect \
  ~/Lab/SnapGeneCollection ~/Downloads/NEB_Enzymes.txt \
  --vault ~/LabVault --extract-primers --keep-original --sync
```

> **Collaborating with SnapGene colleagues:** pStash natively reads and writes `.dna`, `.rna`, and `.prot` files—including verbatim preservation of unknown SnapGene TLV blocks (`0x0B` ancestor blobs, `0x0D` enzyme visibility, `0x12` embedded traces, `0x14` custom base colors).

---

### 4.2 Migrating from Benchling

Benchling is cloud-hosted, so export your workspace from the Benchling web UI first:

1. **Sequences:** Open a Project or Folder → **Export → Bulk Export → GenBank (`.gb`)** (ZIP archive).
2. **Feature Libraries:** **Feature Libraries → Export as CSV**.
3. **Oligos / Registry / CRISPR:** Select items in Registry or CRISPR view → **Export Table (CSV)**.
4. **Notebook (ELN):** **Notebook Entry / Folder → Export → HTML (ZIP)**.

Then drop the `.zip` archive(s) directly into the GUI Migration Wizard or run:

```bash
# Benchling ZIPs are unpacked in-memory; HTML notes automatically rewrite plasmid mentions to [[@PlasmidName]]
pstash migrate --from benchling \
  ~/Downloads/benchling-sequences.zip \
  ~/Downloads/benchling-features.csv \
  ~/Downloads/benchling-oligos.csv \
  ~/Downloads/benchling-notebook.zip \
  --vault ~/LabVault --conflict skip --sync
```

---

### 4.3 Migrating from ApE (A plasmid Editor)

#### Verified OS Auto-Detected Paths
| OS | Preferences & Custom Feature / Enzyme Libraries |
| :--- | :--- |
| **macOS** | `~/Library/Preferences/ApE/`, `~/Library/Application Support/ApE/` |
| **Windows** | `%APPDATA%\ApE\` |
| **Linux** | `~/.ApE/` |

pStash's ApE parser automatically handles tab-delimited `Default_Features.txt` column-order variations across ApE versions, converts Tcl/Tk named colors (`cyan`, `pink`, `LightBlue`, etc.) to `#RRGGBB`, imports `Default_Enzymes.txt` enzyme groups, and preserves `/ApEinfo_fwdcolor` and `/ApEinfo_revcolor` on `.ape` roundtrips.

```bash
pstash migrate --from ape --auto-detect ~/Lab/ApE_Plasmids/ \
  --vault ~/LabVault --conflict rename --sync
```

---

### 4.4 Migrating from Geneious Prime

#### Verified OS Auto-Detected Paths
| OS | Default Local Workspace Directories |
| :--- | :--- |
| **macOS** | `~/Geneious <version> Data/`, `~/Library/Application Support/Geneious/` |
| **Windows** | `%USERPROFILE%\Geneious <version> Data\`, `%APPDATA%\Geneious\` |
| **Linux** | `~/Geneious <version> Data/`, `~/.geneious/` |

Export any project folder in Geneious Prime via **File → Export → Documents → Geneious Format (`.geneious`)** (or GenBank `.gb` + CSV oligo tables), then run:

```bash
# Direct native .geneious ZIP+XML import (preserves folders, colors, and primers w/ 5' extensions)
pstash migrate --from geneious ~/Exports/CloningProject.geneious \
  --vault ~/LabVault --sync
```

---

## 5. Post-Migration Verification Checklist

1. **Test Auto-Annotation with Your Migrated Custom Features:**
   ```bash
   pstash annotate ~/LabVault/my_unannotated_construct.pstash.json --vault ~/LabVault --json
   ```
   Confirm your migrated SnapGene `.ftrs`, Benchling CSV, or ApE `Default_Features.txt` motifs appear in `newFeatures` (`pstash annotate` also auto-discovers the nearest `.pstash/custom-features.json` when `--vault` is omitted).
2. **Enable Git Diffs on Imported `.dna` Files:**
   ```bash
   pstash git-init --dir ~/LabVault
   ```
3. **Re-Run Safely Anytime:** Running `pstash migrate ... --conflict skip` on an updated export folder is deterministic and idempotent—only new constructs, features, oligos, or notes are added.

---

*All third-party product names, file formats, and trademarks (including SnapGene, Benchling, Geneious, ApE, Vector NTI, NEB, Thermo Fisher, IDT, and Twist) are the property of their respective owners. pStash is an independent open-source project and is not affiliated with or endorsed by them.*
