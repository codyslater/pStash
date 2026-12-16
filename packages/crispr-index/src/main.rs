use pvault_crispr_index::{
    build_index_from_fasta_gtf, CasEnzyme, GenomeIndex, OffTargetSearchResult, SearchOptions,
};
use std::env;
use std::path::PathBuf;
use std::process;

fn print_usage() {
    eprintln!(
        "pvault-offtarget — Whole-genome 2-bit CRISPR off-target index CLI\n\n\
        USAGE:\n  \
          pvault-offtarget build --fasta <PATH> --out <PATH.pvgenome> [--gtf <PATH>] [--genome-id <ID>] [--enzyme SpCas9|SaCas9|Cas12a] [--no-nag]\n  \
          pvault-offtarget query --index <PATH.pvgenome> --guide <SPACER> [--guide <SPACER> ...] [--max-mm <0..4>] [--no-nag] [--bulge] [--max-hits <N>] [--json]\n"
    );
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn format_result_json(r: &OffTargetSearchResult) -> String {
    let mut out = String::new();
    out.push('{');
    out.push_str(&format!(
        "\"spacer\":{},\"casEnzyme\":{},\"genomeId\":{},\"source\":\"binary\",\"mitSpecificity\":{:.1},\"cfdSpecificity\":{:.1},\"totalOffTargets\":{},\"exonicOffTargets\":{},\"intronicOffTargets\":{},\"intergenicOffTargets\":{},\"elapsedMs\":{:.2},\"hits\":[",
        json_escape(&r.guide_spacer),
        json_escape(r.enzyme.as_str()),
        json_escape(&r.genome_id),
        r.mit_specificity,
        r.cfd_specificity,
        r.total_off_targets,
        r.exonic_off_targets,
        r.intronic_off_targets,
        r.intergenic_off_targets,
        r.elapsed_ms
    ));

    for (i, h) in r.hits.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let mm_list: Vec<String> = h.mismatch_positions.iter().map(|p| p.to_string()).collect();
        let gene_json = match &h.gene {
            Some(g) => json_escape(g),
            None => "null".to_string(),
        };
        let bulge_pos_json = match h.bulge_position {
            Some(p) => p.to_string(),
            None => "null".to_string(),
        };
        out.push_str(&format!(
            "{{\"chromosome\":{},\"position\":{},\"strand\":{},\"spacer\":{},\"pam\":{},\"mismatches\":{},\"mismatchPositions\":[{}],\"bulgeType\":{},\"bulgePosition\":{},\"mitScore\":{:.4},\"cfdScore\":{:.4},\"regionClass\":{},\"gene\":{}}}",
            json_escape(&h.chromosome),
            h.position,
            h.strand,
            json_escape(&h.spacer),
            json_escape(&h.pam),
            h.mismatches,
            mm_list.join(","),
            json_escape(h.bulge_type.as_str()),
            bulge_pos_json,
            h.mit_score,
            h.cfd_score,
            json_escape(h.region_class.as_str()),
            gene_json
        ));
    }

    out.push_str("]}");
    out
}

fn cmd_build(args: &[String]) -> Result<(), String> {
    let mut fasta: Option<PathBuf> = None;
    let mut gtf: Option<PathBuf> = None;
    let mut out: Option<PathBuf> = None;
    let mut genome_id: Option<String> = None;
    let mut enzyme = CasEnzyme::SpCas9;
    let mut include_nag = true;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--fasta" => {
                i += 1;
                fasta = Some(PathBuf::from(args.get(i).ok_or("--fasta requires a path")?));
            }
            "--gtf" | "--gff" => {
                i += 1;
                gtf = Some(PathBuf::from(args.get(i).ok_or("--gtf requires a path")?));
            }
            "--out" | "-o" => {
                i += 1;
                out = Some(PathBuf::from(args.get(i).ok_or("--out requires a path")?));
            }
            "--genome-id" => {
                i += 1;
                genome_id = Some(args.get(i).ok_or("--genome-id requires a value")?.clone());
            }
            "--enzyme" => {
                i += 1;
                enzyme = CasEnzyme::from_str_name(args.get(i).ok_or("--enzyme requires a value")?)?;
            }
            "--no-nag" => {
                include_nag = false;
            }
            other => return Err(format!("Unknown flag for build: {}", other)),
        }
        i += 1;
    }

    let fasta_path = fasta.ok_or("Missing required --fasta <PATH>")?;
    let out_path = out.ok_or("Missing required --out <PATH.pvgenome>")?;
    let gid = genome_id.unwrap_or_else(|| {
        out_path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "custom".to_string())
    });

    let idx = build_index_from_fasta_gtf(
        &fasta_path,
        gtf.as_deref(),
        &out_path,
        &gid,
        enzyme,
        include_nag,
    )?;

    println!(
        "{{\"ok\":true,\"genomeId\":{},\"enzyme\":{},\"numChroms\":{},\"numGenes\":{},\"numSites\":{},\"outputPath\":{}}}",
        json_escape(&idx.header.genome_id),
        json_escape(idx.header.enzyme.as_str()),
        idx.header.num_chroms,
        idx.header.num_genes,
        idx.header.num_sites,
        json_escape(&out_path.to_string_lossy())
    );
    Ok(())
}

fn cmd_query(args: &[String]) -> Result<(), String> {
    let mut index_path: Option<PathBuf> = None;
    let mut guides: Vec<String> = Vec::new();
    let mut max_mm: u8 = 4;
    let mut include_nag = true;
    let mut allow_bulge = false;
    let mut max_hits: usize = 200;
    let mut as_json = true;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--index" | "-i" => {
                i += 1;
                index_path = Some(PathBuf::from(args.get(i).ok_or("--index requires a path")?));
            }
            "--guide" | "-g" => {
                i += 1;
                let val = args.get(i).ok_or("--guide requires a spacer")?;
                for g in val.split(',') {
                    let trimmed = g.trim();
                    if !trimmed.is_empty() {
                        guides.push(trimmed.to_string());
                    }
                }
            }
            "--max-mm" => {
                i += 1;
                max_mm = args
                    .get(i)
                    .ok_or("--max-mm requires an integer")?
                    .parse()
                    .map_err(|_| "--max-mm must be 0..4".to_string())?;
            }
            "--max-hits" => {
                i += 1;
                max_hits = args
                    .get(i)
                    .ok_or("--max-hits requires an integer")?
                    .parse()
                    .map_err(|_| "--max-hits must be an integer".to_string())?;
            }
            "--no-nag" => {
                include_nag = false;
            }
            "--bulge" => {
                allow_bulge = true;
            }
            "--json" => {
                as_json = true;
            }
            "--table" => {
                as_json = false;
            }
            other => return Err(format!("Unknown flag for query: {}", other)),
        }
        i += 1;
    }

    let path = index_path.ok_or("Missing required --index <PATH.pvgenome>")?;
    if guides.is_empty() {
        return Err("Missing at least one --guide <SPACER>".to_string());
    }

    let idx = GenomeIndex::load(&path)?;
    let opts = SearchOptions {
        max_mismatches: max_mm,
        include_nag,
        allow_bulge,
        max_hits,
        exclude_locus: None,
    };

    let mut results = Vec::with_capacity(guides.len());
    for g in &guides {
        results.push(idx.search(g, &opts)?);
    }

    if as_json {
        let items: Vec<String> = results.iter().map(format_result_json).collect();
        println!("{{\"ok\":true,\"results\":[{}]}}", items.join(","));
    } else {
        for r in &results {
            println!(
                "Guide {} | MIT {:.1} | CFD {:.1} | Off-targets {} (Exonic {}, Intronic {}, Intergenic {}) | {:.2} ms",
                r.guide_spacer,
                r.mit_specificity,
                r.cfd_specificity,
                r.total_off_targets,
                r.exonic_off_targets,
                r.intronic_off_targets,
                r.intergenic_off_targets,
                r.elapsed_ms
            );
            for h in &r.hits {
                println!(
                    "  [{}] {}:{} ({}) {}+{} MM={} MIT={:.3} CFD={:.3} {}",
                    h.region_class.as_str(),
                    h.chromosome,
                    h.position + 1,
                    if h.strand == 1 { "+" } else { "-" },
                    h.spacer,
                    h.pam,
                    h.mismatches,
                    h.mit_score,
                    h.cfd_score,
                    h.gene.as_deref().unwrap_or("")
                );
            }
        }
    }

    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || args[0] == "--help" || args[0] == "-h" {
        print_usage();
        return;
    }

    let res = match args[0].as_str() {
        "build" => cmd_build(&args[1..]),
        "query" => cmd_query(&args[1..]),
        other => Err(format!("Unknown subcommand '{}'", other)),
    };

    if let Err(err) = res {
        eprintln!("Error: {}", err);
        process::exit(1);
    }
}
