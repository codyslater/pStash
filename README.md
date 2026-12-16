# CrackGene

Open-source (**MIT License**), local-first, cross-platform molecular biology suite and AI-agent platform.

## Workspace Layout

- `packages/bio-data` (`@crackgene/bio-data`) — Curated open scientific datasets (REBASE enzymes, common plasmid features, Potapov overhang fidelity matrices, codon tables, DNA ladders, CRISPR models).
- `packages/bio-core` (`@crackgene/bio-core`) — Pure TypeScript bioinformatics, file codecs (`.dna`, `.gb`/`.ape`, `.fa`, `.ab1`, `.fastq`, `.cgene.json`), thermodynamics, cloning, alignment, CRISPR, and export engine.
- `packages/mcp-server` (`@crackgene/mcp-server`) — Deterministic MCP server for AI agents (Claude, Codex, Antigravity, Cursor) with optional live canvas sync.
- `packages/cli` (`@crackgene/cli`) — First-class `crackgene` CLI with human-readable output and strict `--json` mode.
- `apps/web` (`@crackgene/web`) — React 19 + Tailwind CSS v4 + Retina Canvas 2D workbench UI.
- `apps/desktop` — Thin Tauri v2 native desktop shell (macOS & Windows).

## Development

```bash
npm install
npm run typecheck
npm test
npm run dev:web
```

## License

MIT — see [LICENSE](./LICENSE).
