import { STARTER_PLASMIDS } from "@crackgene/bio-core";

export function App() {
  return (
    <main className="min-h-screen bg-[#0B0D12] text-slate-100 p-8 font-sans">
      <h1 className="text-2xl font-semibold tracking-tight">CrackGene</h1>
      <p className="mt-1 text-sm text-slate-400">
        Wave 0 scaffold ready — {STARTER_PLASMIDS.length} starter plasmids loaded.
      </p>
      <ul className="mt-4 space-y-2 text-sm font-mono">
        {STARTER_PLASMIDS.map((plasmid) => (
          <li
            key={plasmid.id}
            className="rounded border border-white/10 bg-[#12151E] px-3 py-2"
          >
            {plasmid.name} — {plasmid.sequence.length.toLocaleString()} bp ({plasmid.topology})
          </li>
        ))}
      </ul>
    </main>
  );
}

export default App;
