/**
 * Curated canonical amino-acid sequences for codon-agnostic 6-frame translated
 * plasmid auto-annotation (FPbase, Swiss-Prot, Addgene open consensus, iGEM/SEVA/YTK).
 *
 * Even if a coding sequence is heavily codon-optimized (zero nucleotide k-mer overlap),
 * 6-frame AA seed-and-extend identifies these reporters, resistance markers, tags,
 * recombinases, and CRISPR editors cleanly.
 */

import type { CommonFeatureType } from "./common-features";

export interface ProteinFeatureTemplate {
  id: string;
  name: string;
  type: CommonFeatureType;
  /** Canonical 1-letter uppercase amino acid sequence (without terminal stop `*`). */
  aminoAcidSequence: string;
  color: string;
  aliases?: readonly string[];
  description?: string;
  sourceDb: "FPbase" | "Swiss-Prot" | "Addgene-Open" | "iGEM" | "SEVA" | "NCBI";
  accession?: string;
  license: "CC0" | "CC-BY-4.0" | "MIT" | "Public-Domain";
  category:
    | "reporter"
    | "resistance"
    | "tag"
    | "cleavage"
    | "recombinase"
    | "regulator"
    | "crispr";
  /** Optional fluorescence wavelengths (nm) for FPbase reporters. */
  exMaxNm?: number;
  emMaxNm?: number;
}

export const PROTEIN_FEATURE_TEMPLATES: readonly ProteinFeatureTemplate[] = [
  // ── Fluorescent Reporters (FPbase / Public Domain) ───────────────────────
  {
    id: "prot-egfp",
    name: "eGFP",
    type: "reporter",
    aminoAcidSequence:
      "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDFFKSAMPEGYVQERTIFFKDDGNYKTRAEVKFEGDTLVNRIELKGIDFKEDGNILGHKLEYNYNSHNVYIMADKQKNGIKVNFKIRHNIEDGSVQLADHYQQNTPIGDGPVLLPDNHYLSTQSALSKDPNEKRDHMVLLEFVTAAGITLGMDELYK",
    color: "#10B981",
    aliases: ["EGFP", "GFP", "enhanced GFP"],
    description: "Enhanced Green Fluorescent Protein (F64L/S65T, Ex 488 / Em 509 nm).",
    sourceDb: "FPbase",
    accession: "R9NL8",
    license: "CC-BY-4.0",
    category: "reporter",
    exMaxNm: 488,
    emMaxNm: 509,
  },
  {
    id: "prot-mcherry",
    name: "mCherry",
    type: "reporter",
    aminoAcidSequence:
      "MVSKGEEDNMAIIKEFMRFKVHMEGSVNGHEFEIEGEGEGRPYEGTQTAKLKVTKGGPLPFAWDILSPQFMYGSKAYVKHPADIPDYLKLSFPEGFKWERVMNFEDGGVVTVTQDSSLQDGEFIYKVKLRGTNFPSDGPVMQKKTMGWEASSERMYPEDGALKGEIKQRLKLKDGGHYDAEVKTTYKAKKPVQLPGAYNVNIKLDITSHNEDYTIVEQYERAEGRHSTGGMDELYK",
    color: "#F43F5E",
    aliases: ["mCherry", "RFP"],
    description: "Monomeric red fluorescent protein derived from DsRed (Ex 587 / Em 610 nm).",
    sourceDb: "FPbase",
    accession: "ZFP53",
    license: "CC-BY-4.0",
    category: "reporter",
    exMaxNm: 587,
    emMaxNm: 610,
  },
  {
    id: "prot-mneongreen",
    name: "mNeonGreen",
    type: "reporter",
    aminoAcidSequence:
      "MVSKGEEDNMASLPATHELHIFGSINGVDFDMVGQGTGNPNDGYEELNLKSTKGDLQFSPWILVPHIGYGFHQYLPYPDGMSPFQAAMVDGSGYQVHRTMQFEDGASLTVNYRYTYEGSHIKGEAQVKGTGFPADGPVMTNSLTAADWCRSKKTYPNDKTIISTFKWSYTTGNGKRYRSTARTTYTFAKPMAANYLKNQPMYVFRKTELKHSKTELNFKEWQKAFTDVMGMDELYK",
    color: "#22C55E",
    aliases: ["mNG", "mNeonGreen"],
    description: "Ultra-bright monomeric yellow-green FP from Branchiostoma lanceolatum (Ex 506 / Em 517 nm).",
    sourceDb: "FPbase",
    accession: "ZRKCF",
    license: "CC-BY-4.0",
    category: "reporter",
    exMaxNm: 506,
    emMaxNm: 517,
  },
  {
    id: "prot-mscarlet",
    name: "mScarlet",
    type: "reporter",
    aminoAcidSequence:
      "MVSKGEAVIKEFMRFKVHMEGSMNGHEFEIEGEGEGRPYEGTQTAKLKVTKGGPLPFSWDILSPQFMYGSRAFTKHPADIPDYYKQSFPEGFKWERVMNFEDGGAVTVTQDTSLEDGTLIYKVKLRGTNFPPDGPVMQKKTMGWEASTERLYPEDGVLKGDIKMALRLKDGGRYLADFKTTYKAKKPVQMPGAYNVDRKLDITSHNEDYTVVEQYERSEGRHSTGGMDELYK",
    color: "#E11D48",
    aliases: ["mScarlet", "mScarlet-I"],
    description: "Bright monomeric red fluorescent protein (Ex 569 / Em 594 nm).",
    sourceDb: "FPbase",
    accession: "6V29R",
    license: "CC-BY-4.0",
    category: "reporter",
    exMaxNm: 569,
    emMaxNm: 594,
  },
  {
    id: "prot-sfgfp",
    name: "sfGFP",
    type: "reporter",
    aminoAcidSequence:
      "MSKGEELFTGVVPILVELDGDVNGHKFSVRGEGEGDATNGKLTLKFICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKRHDFFKSAMPEGYVQERTISFKDDGTYKTRAEVKFEGDTLVNRIELKGIDFKEDGNILGHKLEYNFNSHNVYITADKQKNGIKANFKIRHNVEDGSVQLADHYQQNTPIGDGPVLLPDNHYLSTQSVLSKDPNEKRDHMVLLEFVTAAGITHGMDELYK",
    color: "#34D399",
    aliases: ["superfolder GFP", "sfGFP"],
    description: "Superfolder GFP with robust folding and rapid maturation (Ex 485 / Em 510 nm).",
    sourceDb: "FPbase",
    accession: "B4SOW",
    license: "CC-BY-4.0",
    category: "reporter",
    exMaxNm: 485,
    emMaxNm: 510,
  },
  // ── Selectable Markers (Swiss-Prot / Public Domain) ──────────────────────
  {
    id: "prot-ampr",
    name: "AmpR (bla)",
    type: "resistance",
    aminoAcidSequence:
      "MSIQHFRVALIPFFAAFCLPVFAHPETLVKVKDAEDQLGARVGYIELDLNSGKILESFRPEERFPMMSTFKVLLCGAVLSRIDAGQEQLGRRIHYSQNDLVEYSPVTEKHLTDGMTVRELCSAAITMSDNTAANLLLTTIGGPKELTAFLHNMGDHVTRLDRWEPELNEAIPNDERDTTMPVAMATTLRKLLTGELLTLASRQQLIDWMEADKVAGPLLRSALPAGWFIADKSGAGERGSRGIIAALGPDGKPSRIVVIYTTGSQATMDERNRQIAEIGASLIKHW",
    color: "#10B981",
    aliases: ["AmpR", "bla", "beta-lactamase", "ApR"],
    description: "TEM-1 beta-lactamase conferring ampicillin/carbenicillin resistance.",
    sourceDb: "Swiss-Prot",
    accession: "P62593",
    license: "CC-BY-4.0",
    category: "resistance",
  },
  {
    id: "prot-kanr",
    name: "KanR (nptII)",
    type: "resistance",
    aminoAcidSequence:
      "MSHIQRETSCSRPRLNSNMDADLYGYKWARDNVGQSGATIYRLYGKPDAPELFLKHGKGSVANDVTDEMVRLNWLTEFMPLPTIKHFIRTPDDAWLLTTAIPGKTAFQVLEEYPDSGENIVDALAVFLRRLHSIPVCNCPFNSDRVFRLAQAQSRMNNGLVDASDFDDERNGWPVEQVWKEMHKLLPFSPDSVVTHGDFSLDNLIFDEGKLIGCIDVGRVGIADRYQDLAILWNCLGEFSPSLQKRLFQKYGIDNPDMNKLQFHLMLDEFF",
    color: "#10B981",
    aliases: ["KanR", "NeoR", "aph(3')-Ia", "nptII"],
    description: "Aminoglycoside 3'-phosphotransferase conferring kanamycin resistance.",
    sourceDb: "Swiss-Prot",
    accession: "P00551",
    license: "CC-BY-4.0",
    category: "resistance",
  },
  {
    id: "prot-cmr",
    name: "CmR (cat)",
    type: "resistance",
    aminoAcidSequence:
      "MEKKITGYTTVDISQWHRKEHFEAFQSVAQCTYNQTVQLDITAFLKTVKKNKHKFYPAFIHILARLMNAHPEFRMAMKDGELVIWDSVHPCYTVFHEQTETFSSLWSEYHDDFRQFLHIYSQDVACYGENLAYFPKGFIENMFFVSANPWVSFTSFDLNVANMDNFFAPVFTMGKYYTQGDKVLMPLAIQVHHAVCDGFHVGRMLNELQQYCDEWQGGA",
    color: "#10B981",
    aliases: ["CmR", "CAT", "chloramphenicol acetyltransferase"],
    description: "Chloramphenicol acetyltransferase conferring chloramphenicol resistance.",
    sourceDb: "Swiss-Prot",
    accession: "P62577",
    license: "CC-BY-4.0",
    category: "resistance",
  },
  {
    id: "prot-puror",
    name: "PuroR (pac)",
    type: "resistance",
    aminoAcidSequence:
      "MTEYKPTVRLATRDDVPRAVRTLAAAFADYPATRHTVDPDRHIERVTELQELFLTRVGLDIGKVWVADDGAAVAVWTTPESVEAGAVFAEIGPRMAELSGSRLAAQQQMEGLLAPHRPKEPAWFLATVGVSPDHQGKGLGSAVVLPGVEAAERAGVPAFLETSAPRNLPFYERLGFTVTADVEVPEGPRTWCMTRKPGA",
    color: "#10B981",
    aliases: ["PuroR", "pac", "puromycin N-acetyltransferase"],
    description: "Puromycin N-acetyltransferase conferring mammalian puromycin resistance.",
    sourceDb: "Swiss-Prot",
    accession: "P13249",
    license: "CC-BY-4.0",
    category: "resistance",
  },
  {
    id: "prot-blastr",
    name: "BlastR (bsd)",
    type: "resistance",
    aminoAcidSequence:
      "MKTFNISQQDLELVEVATEKITMLYEDNKHHVGAAIRTKTGEIISAVHIEAYIGRVTVCAEAIAIGSAVSNGQKDFDTIVAVRHPYSDEVDRSIRVVSPCGTCRELISDYAPDCFVLIEINGKLVKTTIEELIPLKYTRN",
    color: "#10B981",
    aliases: ["BlastR", "BSD", "blasticidin S deaminase"],
    description: "Blasticidin S deaminase conferring mammalian blasticidin resistance.",
    sourceDb: "Swiss-Prot",
    accession: "P0C2P0",
    license: "CC-BY-4.0",
    category: "resistance",
  },
  // ── Regulatory & Recombinase Proteins ────────────────────────────────────
  {
    id: "prot-cre",
    name: "Cre recombinase",
    type: "CDS",
    aminoAcidSequence:
      "MSNLLTVHQNLPALPVDATSDEVRKNLMDMFRDRQAFSEHTWKMLLSVCRSWAAWCKLNNRKWFPAEPEDVRDYLLYLQARGLAVKTIQQHLGQLNMLHRRSGLPRPSDSNAVSLVMRRIRKENVDAGERAKQALAFERTDFDQVRSLMENSDRCQDIRNLAFLGIAYNTLLRIAEIARIRVKDISRTDGGRMLIHIGRTKTLVSTAGVEKALSLGVTKLVERWISVSGVADDPNNYLFCRVRKNGVAAPSATSQLSTRALEGIFEATHRLIYGAKDDSGQRYLAWSGHSARVGAARDMARAGVSIPEIMQAGGWTNVNIVMNYIRNLDSETGAMVRLLEDGD",
    color: "#6366F1",
    aliases: ["Cre", "P1 Cre"],
    description: "Bacteriophage P1 site-specific loxP recombinase.",
    sourceDb: "Swiss-Prot",
    accession: "P06956",
    license: "CC-BY-4.0",
    category: "recombinase",
  },
  {
    id: "prot-ccdb",
    name: "ccdB",
    type: "CDS",
    aminoAcidSequence:
      "MQFKVYTYKRESRYRLFVDVQSDIIDTPGRRMVIPLASARLLSDKVSRELYPVVHIGDESWRMMTTDMASVPVSVIGEEVADLSHRENDIKNAINLMFWGI",
    color: "#EF4444",
    aliases: ["ccdB", "CcdB toxin"],
    description: "DNA gyrase poison used for Gateway donor/destination vector counter-selection.",
    sourceDb: "Swiss-Prot",
    accession: "P62554",
    license: "CC-BY-4.0",
    category: "regulator",
  },
  // ── Short Epitope Tags, 2A Self-Cleaving Peptides, Localization & Protease Sites ──
  {
    id: "prot-p2a",
    name: "P2A",
    type: "linker",
    aminoAcidSequence: "ATNFSLLKQAGDVEENPGP",
    color: "#06B6D4",
    aliases: ["P2A", "porcine teschovirus-1 2A"],
    description: "2A ribosome-skipping self-cleaving peptide (19 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-t2a",
    name: "T2A",
    type: "linker",
    aminoAcidSequence: "EGRGSLLTCGDVEENPGP",
    color: "#06B6D4",
    aliases: ["T2A", "Thosea asigna virus 2A"],
    description: "2A ribosome-skipping self-cleaving peptide (18 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-e2a",
    name: "E2A",
    type: "linker",
    aminoAcidSequence: "QCTNYALLKLAGDVESNPGP",
    color: "#06B6D4",
    aliases: ["E2A"],
    description: "Equine rhinitis A virus 2A self-cleaving peptide (20 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-3xflag",
    name: "3xFLAG",
    type: "tag",
    aminoAcidSequence: "DYKDHDGDYKDHDIDYKDDDDK",
    color: "#14B8A6",
    aliases: ["3xFLAG", "3x-FLAG"],
    description: "Triple FLAG epitope tag for high-sensitivity immunodetection (22 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-flag",
    name: "FLAG",
    type: "tag",
    aminoAcidSequence: "DYKDDDDK",
    color: "#14B8A6",
    aliases: ["FLAG tag"],
    description: "FLAG epitope tag (8 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-ha",
    name: "HA tag",
    type: "tag",
    aminoAcidSequence: "YPYDVPDYA",
    color: "#14B8A6",
    aliases: ["HA", "hemagglutinin tag"],
    description: "Influenza hemagglutinin epitope tag (9 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-myc",
    name: "Myc tag",
    type: "tag",
    aminoAcidSequence: "EQKLISEEDL",
    color: "#14B8A6",
    aliases: ["c-Myc", "Myc"],
    description: "Human c-Myc epitope tag (10 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-v5",
    name: "V5 tag",
    type: "tag",
    aminoAcidSequence: "GKPIPNPLLGLDST",
    color: "#14B8A6",
    aliases: ["V5"],
    description: "Simian virus 5 paramyxovirus epitope tag (14 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-strep2",
    name: "Strep-tag II",
    type: "tag",
    aminoAcidSequence: "WSHPQFEK",
    color: "#14B8A6",
    aliases: ["StrepII", "Strep-tag II"],
    description: "Streptavidin-binding affinity tag (8 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-sv40-nls",
    name: "SV40 NLS",
    type: "signal_peptide",
    aminoAcidSequence: "PKKKRKV",
    color: "#A855F7",
    aliases: ["NLS", "SV40 nuclear localization signal"],
    description: "Simian virus 40 large T-antigen nuclear localization signal (7 aa).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-tev-site",
    name: "TEV cleavage site",
    type: "linker",
    aminoAcidSequence: "ENLYFQS",
    color: "#F59E0B",
    aliases: ["TEV", "TEV site"],
    description: "Tobacco Etch Virus protease recognition sequence (cleaves Q/S).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-hrv3c-site",
    name: "HRV 3C site",
    type: "linker",
    aminoAcidSequence: "LEVLFQGP",
    color: "#F59E0B",
    aliases: ["PreScission", "3C site"],
    description: "Human rhinovirus 3C / PreScission protease recognition site (cleaves Q/G).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-thrombin-site",
    name: "Thrombin site",
    type: "linker",
    aminoAcidSequence: "LVPRGS",
    color: "#F59E0B",
    aliases: ["Thrombin"],
    description: "Thrombin protease recognition site (cleaves R/G).",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "cleavage",
  },
  {
    id: "prot-6xhis",
    name: "6xHis",
    type: "tag",
    aminoAcidSequence: "HHHHHH",
    color: "#14B8A6",
    aliases: ["His6", "His-tag", "polyhistidine"],
    description: "Hexahistidine IMAC affinity purification tag.",
    sourceDb: "Addgene-Open",
    license: "CC0",
    category: "tag",
  },
  {
    id: "prot-spcas9-n",
    name: "SpCas9 (N-term / RuvC-I)",
    type: "CDS",
    aminoAcidSequence:
      "MDKKYSIGLDIGTNSVGWAVITDEYKVPSKKFKVLGNTDRHSIKKNLIGALLFDSGETAEATRLKRTARRRYTRRKNRICYLQEIFSNEMAKVDDSFFHRLEESFLVEEDKKHERHPIFGNIVDEVAYHEKYPTIYHLRKKLVDSTDKADLRLIYLALAHMIKFRGHFLIEGDLNPDNSDVDKLFIQLVQTYNQLFEENPINASGVDAKAILSARLSKSRRLENLIAQLPGEKKNGLFGNLIALSLGLTPNFKSNFDLAEDAKLQLSKDTYDDDLDNLLAQIGDQYADLFLAAKNLSDAILLSDILRVNTEITKAPLSASMIKRYDEHHQDLTLLKALVRQQLPEKYKEIFFDQSKNGYAGYIDGGASQEEFYKFIKPILEKMDGTEELLVKLNREDLLRKQRTFDNGSIPHQIHLGELHAILRRQEDFYPFLKDNREKIEKILTFRIPYYVGPLARGNSRFAWMTRKSEETITPWNFEEVVDKGASAQSFIERMTNFDKNLPNEKVLPKHSLLYEYFTVYNELTKVKYVTEGMRKPAFLSGEQKKAIVDLLFKTNRKVTVKQLKEDYFKKIECFDSVEISGVEDRFNASLGTYHDLLKIIKDKDFLDNEENEDILEDIVLTLTLFEDREMIEERLKTYAHLFDDKVMKQLKRRRYTGWGRLSRKLINGIRDKQSGKTILDFLKSDGFANRNFMQLIHDDSLTFKEDIQKAQVSGQGDSLHEHIANLAGSPAIKKGILQTVKVVDELVKVMGRHKPENIVIEMARENQTTQKGQKNSRERMKRIEEGIKELGSQILKEHPVENTQLQNEKLYLYYLQNGRDMYVDQELDINRLSDYDVDHIVPQSFLKDDSIDNKVLTRSDKNRGKSDNVPSEEVVKKMKNYWRQLLNAKLITQRKFDNLTKAERGGLSELDKAGFIKRQLVETRQITKHVAQILDSRMNTKYDENDKLIREVKVITLKSKLVSDFRKDFQFYKVREINNYHHAHDAYLNAVVGTALIKKYPKLESEFVYGDYKVYDVRKMIAKSEQEIGKATAKYFFYSNIMNFFKTEITLANGEIRKRPLIETNGETGEIVWDKGRDFATVRKVLSMPQVNIVKKTEVQTGGFSKESILPKRNSDKLIARKKDWDPKKYGGFDSPTVAYSVLVVAKVEKGKSKKLKSVKELLGITIMERSSFEKNPIDFLEAKGYKEVKKDLIIKLPKYSLFELENGRKRMLASAGELQKGNELALPSKYVNFLYLASHYEKLKGSPEDNEQKQLFVEQHKHYLDEIIEQISEFSKRVILADANLDKVLSAYNKHRDKPIREQAENIIHLFTLTNLGAPAAFKYFDTTIDRKRYTSTKEVLDATLIHQSITGLYETRIDLSQLGGD",
    color: "#6366F1",
    aliases: ["SpCas9", "Cas9", "hSpCas9"],
    description: "Streptococcus pyogenes Cas9 endonuclease (1368 aa).",
    sourceDb: "Swiss-Prot",
    accession: "Q99ZW2",
    license: "CC-BY-4.0",
    category: "crispr",
  },
];
