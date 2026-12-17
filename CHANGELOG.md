# Changelog

All notable changes to **pStash** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.1.2] - 2026-12-17

### Fixed & Hardened

- **Sequence Verification & Alignment Hardening:** Fixed Nanopore/Plasmidsaurus read-pile consensus verification so low-depth mutated piles (e.g., 4x depth with 100% SNV across all reads) and low-coverage dips can never false-verify as `VERIFIED · 100% identity`; added adaptive callable depth and coverage guards, homopolymer/all-`N` deletion calling, honest mean-read-identity reporting, Sanger severe mixed-peak and indel-onset rejection, `>1x` circular read wrap and large linear indel alignment, cross-codon `3n` chimeric variant classification, and IUPAC/RNA MSA normalization.
- **Multi-Record File Safety & Codec Roundtrip Fidelity:** Added full multi-record preservation and in-place record splicing across `.gb`, `.fasta`, `.gff3`, and `.embl` in both CLI and MCP (`VaultManager`) so editing record #1 never deletes untouched records #2..N; fixed GenBank/EMBL metadata preservation (`REFERENCE`, `COMMENT`, `KEYWORDS`, `SOURCE`, `ORGANISM`, `VERSION`, `primer_bind`, and multiline `/note` indentation), GFF3 qualifiers and `-1` strand exon order, FASTQ Phred+33 Q31–Q93 detection, ABIF/ZTR binary decoding, and SnapGene `.dna` feature edit precedence, comments, and HistoryTree fidelity.
- **Sequence Math, Enzymes, Annotation & Diff:** Fixed `cds-impact` clean in-frame deletion false-nonsense calls, linear inverted-range safety (`RangeError`), circular wrap coordinate clamping, `alignments`/`crisprGuides` coordinate remapping, circular wrapping ORFs and origin-crossing auto-annotation, asymmetric enzyme palindrome detection and `-1` strand ligation scars, and circular/reverse-complement construct diffing.
- **Cloning, Primers, Codon Optimization & CRISPR:** Fixed TOPO-TA overhang polarity (`T[insert]A`), Gateway inverted entry clones and frame-0 `attB` checks, uncut circular insert rejection in restriction-ligation, inverse PCR circular overlap and diverging linear primer rejection, tandem Type IIS Golden Gate domestication and non-standard genetic code codon optimization, Gibson/In-Fusion/CPEC overlap $T_m$ enforcement, and Cas12a/SaCas9/Cas13 vector and circular-wrap fixes.
- **MCP & CLI Validation & Hardening:** Added `#RecordName`/`#index` multi-record addressing, FASTA annotation/verification `.pstash.json` sidecar redirection with warning, `-1` strand edit and codon-optimization fixes, overwrite guards, strict coordinate/sequence/enzyme/port validation, and +123 new regression tests (508 total Vitest + 30 Rust tests).

---

## [0.1.1] - 2026-12-16

### Added

- **Next-Gen Bioinformatics Studios:**
  - **Public Bio-DBs & Local BLAST:** One-click sequence import from Addgene (`#ID`), NCBI GenBank/RefSeq, UniProt, Ensembl (exon/intron/CDS), and iGEM Registry, plus fast circular-aware local seed-and-extend BLAST across the active vault.
  - **MSA & Phylogenetics:** Multiple sequence alignment, consensus/conservation tracks, and phylogenetic tree inspection.
  - **Synthesis Screening & Wet-Lab Calculators:** 0–100 manufacturability complexity scoring (repeats, homopolymers, extreme GC windows, terminal hairpins, forbidden Type IIS sites) with vendor verdicts and wet-lab dilution/molarity calculators.
  - **Prime Editing, ICE, NGS & qPCR:** Ranked Prime Editing pegRNA / epegRNA (`tevopreQ1`/`mpknot`) & PE3 ngRNA design with `BsaI` cloning oligos, Sanger ICE indel deconvolution, NGS amplicon editing quantification, and qPCR primer/probe design.
  - **3D Structure, Antibody, Viral & RNA Folding:** AlphaFold/3D structure inspection, VH/VL/VHH FR1–4 & CDR1–3 antibody developability liability screening, viral vector packaging checks, and Turner nearest-neighbor RNA minimum free energy (MFE) folding.
  - **Plate Assay Analytics:** 96/384-well plate matrix parsing with Livak $2^{-\Delta\Delta C_t}$ qPCR, 4-Parameter Logistic $\text{IC}_{50}/\text{EC}_{50}$ regression, and $\text{OD}_{600}$ microbial doubling-time analysis.
  - **Collaboration, Campaigns & Plugin SDK (`@pstash/plugin-sdk`):** OAuth PKCE team sync (`@pstash/sync-client`, `@pstash/sync-server`), cloning campaign tracking, and official Plugin / Bio-Pack SDK.
- **Cas13 RNA-Targeting CRISPR:** Added RNA-targeting Cas13 nucleases (`RfxCas13d`/CasRx, `LwaCas13a`, `PspCas13b`) with PFS scoring, secondary-structure accessibility, cloning duplex oligos, and IVT crRNA generation.
- **Live GGGenome Whole-Genome Off-Target Screening:** Integrated live GGGenome whole-genome off-target screening, local Rust FM-index (`packages/crispr-index`, `@pstash/genome-api`) index picker, and clear fallback UX when offline.
- **AI Bio-Compiler, Copilot & Cloning Composer:** Deterministic Bio-Compiler diagnostics (frameshifts, premature stops, internal Type IIS sites, GC traps, exact circular duplicates), reviewable Bio-Diff Proposals (`construct_propose_edit`), natural-language end-to-end Cloning Composer (`cloning_compose_plan`), and Wet-Lab Triage.
- **Notion & Google Workspace Integrations:** Bidirectional Notion lab notebook sync (`notion_sync` with automatic DNA/primer/Addgene extraction) and Google Drive / Sheets / Docs / Slides automation (`google_workspace_sync`).
- **50-Tool MCP Server & Live UI Resource:** Expanded `pstash-mcp` from 27/35 tools to **50 typed Zod-validated tools** and **4 resources** (adding `pstash://ui/active-context` plus live canvas focus/callout tools `ui_get_active_context`, `ui_focus_range`, `ui_add_callout`).
- **macOS Pro Typography Scale:** Upgraded default macOS desktop typography scale with persisted UI Text Size settings and `Cmd`/`Ctrl` + `+` / `-` / `0` keyboard shortcuts.

### Changed

- **Universal macOS Release & Distribution Polish:** Synchronized direct download URLs, GitHub release workflows, and Homebrew Cask (`packaging/homebrew/pstash.rb`) to ship real Universal macOS (`pStash_0.1.1_universal.dmg`, Apple Silicon + Intel) alongside Windows x64 Setup (`.exe`) and MSI (`.msi`), with clear unsigned Gatekeeper first-launch instructions (`xattr -cr /Applications/pStash.app`).
- **Documentation & CLI Accuracy:** Updated `README.md`, `docs/AGENT_INTEGRATION.md`, SVG badges, and `pstash` CLI help/agent templates to reflect all 50 MCP tools, 4 resources, full workspace layout, and all 3 bundled starters (`pUC19`, `pET28a-eGFP`, `pX330-Cas9`).

### Security & Scientific Hardening

- Hardened release pipeline (`includeUpdaterJson: false` until updater signing is configured; `--clobber` re-upload of stapled macOS DMGs when Apple notary credentials are present).
- Marked `@pstash/plugin-sdk` as `"private": true`, fixed `@pstash/sync-server` `main` entrypoint (`./dist/server.js`), and added repository/homepage/bugs metadata across all workspace manifests.
- Added security and deterministic scientific validation hardening across desktop, cloning, CRISPR, and MCP/sync workflows.

---

## [0.1.0] - 2026-12-16

### Added

- **Plasmid Maps & Sequence Editor:** Retina circular and linear plasmid maps, 6-frame translation, and publication-grade Dark/Light SVG & PDF vector export.
- **Lossless 25+ Format Codecs (`@pstash/bio-core`):** Read/Write support for SnapGene `.dna`/`.rna`/`.prot`, GenBank, ApE, FASTA, EMBL, GFF3, canonical `.pstash.json`, plus `.ab1` chromatograms and Nanopore FASTQ.
- **In-Silico Cloning & Verification:** Type IIS Golden Gate with overhang ligation fidelity scoring & 1-click silent domestication, Gibson / NEBuilder HiFi, Gateway BP/LR, TOPO TA, restriction/ligation, PCR, Q5/QuikChange SDM, combinatorial batch libraries, Sanger `.ab1` and Plasmidsaurus Nanopore verification, and Ferguson-plot virtual agarose gels.
- **CRISPR Guide Design & Codon Optimization:** SpCas9, SaCas9, Cas12a, SpRY, and xCas9 Doench Rule Set 2 scoring, base-editing windows, and multi-organism codon optimization.
- **Local-First LIMS & AI-Native Tooling:** Offline vault architecture, Git binary `.dna` diff driver (`pstash git-init`), `pstash` CLI (`--json`, `--sync`, `install-agent`), STDIO & Streamable HTTP MCP server with live Desktop WebSocket sync, and native Tauri v2 Desktop app.
