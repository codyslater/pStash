# CrackGene File Format Specification

CrackGene is designed so scientists can drag **any** sequence, chromatogram, alignment, or legacy lab file from any colleague and open it immediately—while guaranteeing **lossless round-trip fidelity** when collaborating with SnapGene, Benchling, ApE, and GenBank users.

All parsers and serializers live in [`packages/bio-core/src/parsers/`](../packages/bio-core/src/parsers/) as pure TypeScript with zero Node-only filesystem dependencies, so the exact same codecs run in Web Workers, Tauri Desktop, `crackgene` CLI, and `crackgene-mcp`.

---

## 1. Canonical `.cgene.json` Format (`schemaVersion: "1.0.0"`)

`.cgene.json` is CrackGene's Git-friendly, human-readable native construct format. Every imported format normalizes into the same canonical `Construct` model defined in [`packages/bio-core/src/types/construct.ts`](../packages/bio-core/src/types/construct.ts).

### Coordinate & Sequence Conventions
- **Internal coordinates:** `0`-indexed half-open intervals `[start, end)`.
- **UI & GenBank/SnapGene display:** `1`-indexed inclusive intervals `[start + 1, end]`.
- **Origin-wrapping circular features:** Represented by ordered `segments` (e.g., `[{ "start": 2500, "end": 2686 }, { "start": 0, "end": 120 }]`), also supporting multi-exon eukaryotic features.
- **Sequences:** Uppercase IUPAC DNA (`A/C/G/T/...`), RNA (`A/C/G/U/...`), or single-letter amino acids (`protein`).
- **Strands:** `1` (forward / Watson), `-1` (reverse / Crick), or `0` (undirected / bidirectional).

### Top-Level Schema

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `schemaVersion` | `"1.0.0"` | Yes | Strict schema version validated by `parseCgene()`. |
| `id` | `string` | Yes | Stable construct identifier / slug. |
| `name` | `string` | Yes | Human-readable construct title (e.g., `"pUC19"`). |
| `description` | `string` | No | Free-text summary or GenBank `DEFINITION`. |
| `topology` | `"circular" \| "linear"` | Yes | Circularity flag governing wrap-around digests, ORFs, alignments, and cloning. |
| `moleculeType` | `"dsDNA" \| "ssDNA" \| "RNA" \| "protein"` | Yes | Polymer type. |
| `sequence` | `string` | Yes | Uppercase residue sequence. |
| `features` | `Feature[]` | Yes | Annotated regions (`id`, `name`, `type`, `segments`, `strand`, `color`, `notes`, `qualifiers`, `translationTable`, `label`). |
| `primers` | `Primer[]` | Yes | Bound primers (`id`, `name`, `sequence`, `start`, `end`, `strand`, `tailLength`, `tm`, `tmFull`, `gcPercent`, `color`, `notes`). |
| `history` | `CloningHistoryNode[]` | Yes | Provenance DAG (`id`, `timestamp`, `operation`, `summary`, `parentIds`, `parentNames`, `enzymesUsed`, `primersUsed`, `sourceSpans`). |
| `alignments` | `AlignmentRecord[]` | Yes | Attached Sanger `.ab1` or Nanopore verification alignments and classified variants. |
| `crisprGuides` | `CrisprGuide[]` | No | Saved CRISPR protospacers, PAMs, Doench RS2 scores, base-editing hits, and cloning oligos. |
| `metadata` | `ConstructMetadata` | Yes | `createdAt`, `updatedAt`, `sourceFormat`, `methylation` (`dam`, `dcm`, `cpg`), `tags`, `inventory`, and `preservedSnapGenePackets`. |

### Minimal `.cgene.json` Example

```json
{
  "schemaVersion": "1.0.0",
  "id": "starter-puc19",
  "name": "pUC19",
  "description": "High-copy E. coli cloning vector (GenBank L09137.2)",
  "topology": "circular",
  "moleculeType": "dsDNA",
  "sequence": "TCGCGCGTTTCGGTGATGAC...",
  "features": [
    {
      "id": "puc19-ampr",
      "name": "AmpR",
      "type": "resistance",
      "segments": [{ "start": 1626, "end": 2487 }],
      "strand": -1,
      "color": "#10B981",
      "translationTable": 11
    }
  ],
  "primers": [],
  "history": [
    {
      "id": "hist-puc19-import",
      "timestamp": "2026-01-01T00:00:00.000Z",
      "operation": "import",
      "summary": "Imported pUC19 reference (2,686 bp)",
      "parentIds": []
    }
  ],
  "alignments": [],
  "metadata": {
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z",
    "sourceFormat": "genbank",
    "methylation": { "dam": true, "dcm": true, "cpg": false },
    "tags": ["cloning-vector", "AmpR"],
    "inventory": {
      "resistance": ["Ampicillin"],
      "strain": "DH5alpha",
      "sequenceVerified": "verified",
      "ncbiAccession": "L09137.2"
    }
  }
}
```

---

## 2. SnapGene Binary TLV Format (`.dna`, `.rna`, `.prot`, `.ftrs`)

Implemented in [`packages/bio-core/src/parsers/snapgene.ts`](../packages/bio-core/src/parsers/snapgene.ts), CrackGene provides full **Read + Write** support for all four native SnapGene binary formats.

### 2.1 19-Byte Binary Cookie Header

Every SnapGene binary file begins with a big-endian 19-byte cookie packet (`0x09`), followed by sequential Type-Length-Value (TLV) packets until EOF:

```text
Offset  Size    Endian  Field
------  ------  ------  ----------------------------------------------------------
0       1       u8      Cookie packet type = 0x09 (9)
1       4       BE u32  Cookie payload length = 0x0000000E (14 bytes)
5       8       ASCII   Magic signature = "SnapGene" (53 6E 61 70 47 65 6E 65)
13      2       BE u16  Sequence Type: 1 = DNA (.dna/.ftrs), 2 = Protein (.prot), 3 = RNA (.rna)
15      2       BE u16  Export Version (default written: 14)
17      2       BE u16  Import Version (default written: 4)
------
19+     Repeat until EOF:
        1       u8      Packet Type ID
        4       BE u32  Payload Length (N bytes)
        N       bytes   Payload
```

### 2.2 Sequence Flags Bitmask (Byte 0 of `0x00` / `0x15` / `0x20`)

| Bit | Mask | Meaning |
| :-: | :--- | :--- |
| 0 | `0x01` | Circular topology (`1` = circular, `0` = linear) |
| 1 | `0x02` | Double-stranded (`1` = `dsDNA`, `0` = `ssDNA`) |
| 2 | `0x04` | Dam methylated (`GATC`) |
| 3 | `0x08` | Dcm methylated (`CCWGG`) |
| 4 | `0x10` | EcoKI methylated (stored in `metadata.tags` as `"methylation:ecoKI"`) |

### 2.3 Canonical TLV Packet Table

| Packet ID | Name | Payload Encoding | CrackGene Handling |
| :--- | :--- | :--- | :--- |
| **`0x00` (0)** | DNA Sequence | `[flags: u8][ASCII DNA]` | Parsed & regenerated on write |
| **`0x01` (1)** | Compressed DNA | `[flags: u8][compressed DNA]` | Legacy/uncommon; not decoded natively (CrackGene reads and writes standard `0x00` uncompressed DNA packets) |
| **`0x05` (5)** | Primers | UTF-8 XML `<Primers>` | Parsed & regenerated (`Construct.primers`) |
| **`0x06` (6)** | Notes | UTF-8 XML `<Notes>` | Parsed & regenerated (`description`, UUID, timestamps, tags) |
| **`0x07` (7)** | History Tree | UTF-8 XML `<HistoryTree>` | Parsed & regenerated (`Construct.history` DAG) |
| **`0x08` (8)** | Additional Sequence Properties | UTF-8 XML | Preserved verbatim on roundtrip |
| **`0x0A` (10)** | Features | UTF-8 XML `<Features>` (1-based inclusive `<Segment range="s-e">`, `directionality` `0\|1\|2\|3`, `<Q>` qualifiers) | Parsed & regenerated (`Construct.features`) |
| **`0x0B` (11)** | History Node (Ancestor Blob) | Binary (often LZMA/zlib embedded `.dna`) | Preserved verbatim on roundtrip |
| **`0x0D` (13)** | Custom Enzyme State | UTF-8 XML | Preserved verbatim on roundtrip |
| **`0x10` / `0x11`** | Alignable Sequences / Oligos | XML / Binary | Parsed where applicable & preserved verbatim |
| **`0x12` (18)** | Embedded Sequence Trace | Binary ZTR chromatogram blob | Preserved verbatim on roundtrip |
| **`0x13` (19)** | Uracil Positions | Binary coordinate list | Preserved verbatim on roundtrip |
| **`0x14` (20)** | Custom DNA Colors | UTF-8 XML `<CustomDNAColors>` | Preserved verbatim on roundtrip |
| **`0x15` (21)** | Protein Sequence (`.prot`) | `[flags: u8][ASCII amino acids]` | Parsed & regenerated on write |
| **`0x1C` (28)** | Extended History / Metadata | Binary / XML | Preserved verbatim on roundtrip |
| **`0x20` (32)** | RNA Sequence (`.rna`) | `[flags: u8][ASCII RNA]` | Parsed & regenerated on write |

### 2.4 Lossless Unknown-Packet Preservation Guarantee

Whenever `parseSnapGene()` reads a `.dna`, `.rna`, or `.prot` file, every TLV packet whose type ID is **not** in the regenerated set (`{0x00, 0x01, 0x05, 0x06, 0x07, 0x09, 0x0A, 0x15, 0x20}`) is stored byte-for-byte in:

```ts
construct.metadata.preservedSnapGenePackets?: Array<{
  packetType: number;
  payloadBase64: string;
}>;
```

When `writeSnapGene()` serializes back to `.dna`/`.rna`/`.prot`, it emits fresh regenerated packets (`0x09`, sequence, `0x0A`, `0x05`, `0x06`, `0x07`) followed by every entry in `preservedSnapGenePackets` verbatim. Even after editing a plasmid in CrackGene or saving via `.cgene.json`, colleagues reopening the exported `.dna` file in SnapGene retain their embedded ancestor history blobs (`0x0B`), custom enzyme visibility (`0x0D`), ZTR traces (`0x12`), and custom base highlights (`0x14`).

### 2.5 SnapGene Custom Common Features (`.ftrs`)

A SnapGene `customCommonFeatures.ftrs` file uses the identical binary TLV framing (`0x09` cookie + `0x00` concatenated DNA + `0x0A` `<Features>` XML). `parseSnapGeneFtrs()` parses the container, slices each feature's segment(s) out of the concatenated sequence, reverse-complements `-1`-strand nucleotide features into canonical `5'→3'` sense motifs, and emits `SnapGeneCommonFeature[]` directly usable by `autoAnnotateConstruct()`. `writeSnapGeneFtrs()` performs the exact inverse.

---

## 3. Complete 25+ Format Compatibility Matrix

Format detection (`detectFormat()` in [`packages/bio-core/src/parsers/detect.ts`](../packages/bio-core/src/parsers/detect.ts)) inspects **binary magic bytes first**, then **text headers**, and finally **extensions**—never trusting extensions alone.

### Tier 1 — Full Read + Write (Lossless Roundtrip)

| # | Format / Software | Extensions | Encoding | Magic Bytes / Sniff Signature | Preserved Metadata |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | **CrackGene Native** | `.cgene.json` | JSON | `{"schemaVersion":"1.0.0",...}` | Full canonical `Construct` (features, primers, History DAG, alignments, CRISPR, methylation, inventory, preserved TLV packets) |
| 2 | **SnapGene DNA** | `.dna` | Binary TLV + XML | `0x09 00 00 00 0E "SnapGene"` (`seqType=1` / packet `0x00`) | dsDNA/ssDNA, circular/linear, Dam/Dcm/EcoKI methylation, features + colors + qualifiers, primers, notes, History Tree, unknown TLV packets verbatim |
| 3 | **SnapGene RNA** | `.rna` | Binary TLV + XML | 19-byte SnapGene cookie (`seqType=3` / packet `0x20`) | RNA sequence, features, colors, primers/probes, notes, history |
| 4 | **SnapGene Protein** | `.prot` | Binary TLV + XML | 19-byte SnapGene cookie (`seqType=2` / packet `0x15`) | Amino acid sequence, domains/sites/regions, colors, notes, history |
| 5 | **SnapGene Custom Features** | `.ftrs` | Binary TLV + XML | 19-byte SnapGene cookie + `.ftrs` | Feature library entries (name, type, `5'→3'` sense sequence, strand, color, qualifiers) |
| 6 | **GenBank / GenPept** | `.gb`, `.gbk`, `.genbank`, `.gen`, `.gp`, `.gpff` | Text | `LOCUS ` ... `ORIGIN` ... `//` | Multi-record support, topology, molecule type, accession, `FEATURES` (`join`, `complement`, origin-wrapping), qualifiers, comments |
| 7 | **ApE (A plasmid Editor)** | `.ape` | Text (GenBank superset) | `LOCUS ` + `/ApEinfo_fwdcolor` / `/ApEinfo_revcolor` | Full GenBank metadata + forward/reverse hex & X11/Tk named colors, `/ApEinfo_label`, `/ApEinfo_hidden` |
| 8 | **FASTA / Multi-FASTA** | `.fa`, `.fasta`, `.fna`, `.faa`, `.fas`, `.ffn`, `.frn` | Text | Leading `>` header line | Header ID, description, DNA/RNA/protein auto-detection, multi-record import/export |
| 9 | **EMBL / ENA Flat File** | `.embl`, `.emb`, `.dat` | Text | `ID   ` + `FT   ` + `SQ   ` ... `//` | Topology, molecule type, accession, description, `FT` features & qualifiers |
| 10 | **GFF3** | `.gff3`, `.gff` | Text (TSV) | `##gff-version 3` (+ optional `##FASTA`) | 1-based coordinates, strand, SO feature type, `Name`/`ID`/`color` attributes, embedded FASTA |
| 11 | **Oligo / Primer Tables** | `.csv`, `.tsv`, `.txt` | Text (RFC-4180) | Delimited headers (`Name`, `Sequence`/`Bases`, `Tm`, `Scale`, `Purification`) | Oligo libraries + IDT (`idt_bulk_tsv`, `idt_bulk_csv`, `idt_plate`), Twist (`twist_csv`), and GenScript (`genscript_csv`) vendor sheets |
| 12 | **Feature Library Tables** | `.csv`, `.tsv` | Text (RFC-4180) | Delimited headers (`Name`, `Type`, `Pattern`/`Sequence`, `Color`) | Benchling & custom feature libraries for auto-annotation |
| 13 | **Collection / Registry Tables** | `.csv`, `.tsv` | Text (RFC-4180) | Delimited headers (`Name`, `Sequence`, `Resistance`, `Backbone`, `Box Location`) | Bulk constructs + inventory metadata cross-join |

### Tier 2 — Full Read / Import

| # | Format / Software | Extensions | Encoding | Magic Bytes / Sniff Signature | Imported Data |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 14 | **Applied Biosystems ABIF** | `.ab1`, `.abi`, `.abd`, `.abf`, `.fsa` | Binary (Tag Dir) | `41 42 49 46` (`"ABIF"`) | 4-dye traces (`DATA9`–`12`), dye order (`FWO_1`), base calls (`PBAS2/1`), Phred scores (`PCON2/1`), peaks (`PLOC2/1`), sample metadata (`SMPL1`) |
| 15 | **Staden SCF (v2 & v3)** | `.scf` | Binary (128B hdr) | `2E 73 63 66` (`".scf"`) | Delta-delta decoded 4-channel traces, base calls, per-base probabilities, peak locations |
| 16 | **Staden ZTR (v1.2)** | `.ztr` | Binary (Chunked) | `AE 5A 54 52 0D 0A 1A 0A` | `SMP4` traces, `BASE`, `BPOS`, `CNF4`, `TEXT` (raw, RLE, Zlib, delta, follow filters) |
| 17 | **FASTQ (ONT / Plasmidsaurus / Illumina)** | `.fastq`, `.fq`, `.fastq.gz`, `.fq.gz` | Text / Gzip | `@` 4-line records (or Gzip `1F 8B`) | Multi-read sequences + Phred+33 / Phred+64 quality scores (pure-TS inflate) |
| 18 | **DNA Strider / SerialCloner** | `.xdna`, `.xdgn` | Binary (112B hdr) | `byte[0]=0`, `seqType∈1..4`, `topology∈0..1`, BE lengths | Sequence, topology, molecule type, comments, `0xFF` SerialCloner feature table |
| 19 | **Geneious Prime Archive** | `.geneious` | Binary (ZIP + XML) | `50 4B 03 04` containing `.geneious`/`.xml` (`<geneiousDocument>`) | Multi-document folder tree, topology, sequences, colored annotations, primers with 5' extensions |
| 20 | **Vector NTI Archive / GenBank** | `.ma4`, `.m4`, `.pa4` | Text (GenBank-derived) | `LOCUS ` + `VNTNAME\|` / `vntifkey` | Sequence, topology, features, Vector NTI colors & ancestry comments |
| 21 | **SBOL 2 / SBOL 3** | `.sbol`, `.xml` | Text (RDF/XML) | `xmlns:sbol="http://sbols.org/v2#"` or `v3#` | Component definitions, sequences, Sequence Ontology roles, strand orientation |
| 22 | **UniProt / Swiss-Prot** | `.uniprot`, `.swiss`, `.swp` | Text | `ID   ` + `AC   ` + `DE   RecName:` + `SQ   SEQUENCE` | Protein sequence, accession, domains/sites (`FT`), description |
| 23 | **GCG Wisconsin** | `.gcg` | Text | `<name> Length: <N> ... Check: <C> ..` | Sequence, name, description |
| 24 | **Clustal Alignment** | `.aln`, `.clustal` | Text | `CLUSTAL` header | Aligned sequence records & consensus |
| 25 | **Benchling Export ZIP** | `.zip` | Binary (ZIP) | `50 4B 03 04` containing `.gb`/`.csv`/`.html` | Full nested constructs, feature libraries, oligos, CRISPR tables, registry metadata, and HTML → Markdown ELN notes |
| 26 | **Legacy Settings & Accessory Files** | `.ini`, `.plist`, `.txt` | Text / XML | `SnapGene.ini`, `com.gslbiotech.SnapGene.plist`, `Default_Features.txt`, `Default_Enzymes.txt` | Custom features, enzyme sets, preferred suppliers, methylation flags, feature color schemes |
| 27 | **Plain Raw Sequence** | `.txt`, `.seq` | Text | Pure IUPAC nucleotide or amino acid characters | Raw DNA, RNA, or protein sequence |

### Tier 3 — Opaque Proprietary Formats (Actionable Guided Import)

For closed binary formats whose schemas are undocumented or encrypted—**QIAGEN CLC Workbench** (`.clc`), **DNASTAR Lasergene SeqBuilder** (`.sbd`), **Clone Manager** (`.cx5`, `.cm5`), **MacVector** (`.mv`, `.mvn`), **SerialCloner Legacy** (`.cow`), and **Pharmacia ALF** (`.alf`)—`detectFormat()` recognizes the format cleanly (`tier: 3`, `format: "unsupported-proprietary"`) and returns software-specific step-by-step instructions to export as `.gb` or `.dna` and drag into CrackGene.
