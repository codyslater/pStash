import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, HelpCircle, X } from "lucide-react";
import type { Construct } from "@crackgene/bio-core";
import { getPanelPalette, type PanelThemeMode } from "./panelTheme";

export interface MetricHelpPopoverProps {
  title: string;
  body: React.ReactNode;
  theme: PanelThemeMode;
  ariaLabel?: string;
  className?: string;
  size?: "sm" | "md";
}

/**
 * Accessible `?` scientific help popover clamped to viewport so it never clips
 * inside narrow 300–344px right inspector panels or overflow-hidden cards.
 * Supports both click-pinning and hover preview, plus Escape / outside-click dismissal.
 */
export const MetricHelpPopover: React.FC<MetricHelpPopoverProps> = ({
  title,
  body,
  theme,
  ariaLabel,
  className = "",
  size = "sm",
}) => {
  const isDark = theme === "dark";
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 280,
  });

  const isOpen = pinned || hovered;

  const updatePosition = useCallback(() => {
    if (!triggerRef.current || typeof window === "undefined") return;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = Math.min(288, vw - 24);
    const estHeight = panelRef.current?.offsetHeight ?? 170;

    let left = rect.left + rect.width / 2 - popWidth / 2;
    left = Math.max(12, Math.min(vw - popWidth - 12, left));

    let top = rect.bottom + 6;
    if (top + estHeight > vh - 12 && rect.top - estHeight - 6 > 12) {
      top = rect.top - estHeight - 6;
    } else if (top + estHeight > vh - 12) {
      top = Math.max(12, vh - estHeight - 12);
    }

    setCoords({ top, left, width: popWidth });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    const onResize = () => updatePosition();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHovered(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      ) {
        setPinned(false);
        setHovered(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const scheduleHoverClose = () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => setHovered(false), 140);
  };

  const cancelHoverClose = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const iconSize = size === "md" ? "h-3.5 w-3.5" : "h-3 w-3";

  return (
    <span
      className={`inline-flex items-center align-middle ${className}`}
      onMouseEnter={() => {
        cancelHoverClose();
        setHovered(true);
      }}
      onMouseLeave={scheduleHoverClose}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel ?? `Explain ${title}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? popoverId : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((prev) => !prev);
        }}
        className={`inline-flex items-center justify-center rounded-full p-0.5 transition-colors cursor-pointer ${
          isOpen
            ? isDark
              ? "text-indigo-300 bg-indigo-500/20"
              : "text-indigo-700 bg-indigo-100"
            : isDark
              ? "text-slate-400 hover:text-indigo-300 hover:bg-white/[0.06]"
              : "text-slate-500 hover:text-indigo-700 hover:bg-slate-200/70"
        }`}
      >
        <HelpCircle className={iconSize} />
      </button>

      {isOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={panelRef}
            id={popoverId}
            role="tooltip"
            onMouseEnter={cancelHoverClose}
            onMouseLeave={scheduleHoverClose}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 80,
            }}
            className={`rounded-lg border p-2.5 text-[11px] leading-relaxed shadow-xl ${
              isDark
                ? "bg-[#151926] border-white/15 text-slate-200 shadow-black/70"
                : "bg-white border-slate-300 text-slate-700 shadow-slate-900/15"
            }`}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span
                className={`text-[11px] font-semibold ${
                  isDark ? "text-slate-100" : "text-slate-900"
                }`}
              >
                {title}
              </span>
              {pinned && (
                <button
                  type="button"
                  aria-label="Close help popover"
                  onClick={() => {
                    setPinned(false);
                    setHovered(false);
                  }}
                  className={`rounded p-0.5 cursor-pointer ${
                    isDark
                      ? "text-slate-400 hover:text-slate-100"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className={isDark ? "text-slate-300" : "text-slate-700"}>
              {body}
            </div>
          </div>,
          document.body
        )}
    </span>
  );
};

/**
 * Reusable scientific explanation copy for flagship biophysical metrics.
 */
export const SCIENTIFIC_HELP = {
  potapov: (enzyme?: string) => (
    <div className="space-y-1.5">
      <p>
        <strong>Potapov / Pryor T4 DNA Ligase Fidelity</strong> estimates the
        fraction of correctly assembled circular constructs from empirical
        ligation frequency matrices.
      </p>
      <p>
        <strong>Diagonal cells</strong> measure cognate Watson-Crick ligation;{" "}
        <strong>off-diagonal cells</strong> measure mis-ligation across all 4
        overhang orientations (Watson-Crick &amp; reverse-complement pairs).
        Overall fidelity is the product of per-overhang fidelities (target{" "}
        <strong>&ge;95%</strong>).
      </p>
      {enzyme === "SapI" && (
        <p className="font-medium text-amber-500 dark:text-amber-300">
          Note: SapI generates 3-bp overhangs and uses a 3-bp heuristic scoring
          model rather than the 4-bp Potapov empirical table.
        </p>
      )}
      {enzyme === "PaqCI" && (
        <p className="font-medium text-amber-500 dark:text-amber-300">
          Note: PaqCI (7-bp Type IIS, 4-bp overhang) uses the BsaI 4-bp T4
          ligase Potapov empirical matrix as a proxy.
        </p>
      )}
    </div>
  ),
  owczarzy: (
    <div className="space-y-1.5">
      <p>
        <strong>Nearest-Neighbor Tm</strong> uses SantaLucia (1998) parameters
        with Owczarzy (2004/2008) monovalent/Mg&sup2;&#8314; salt correction for{" "}
        <strong>NEB Q5</strong> (<code>Ta = min(Tm) + 1°C</code>, max 72°C) and{" "}
        <strong>Taq</strong> (<code>Ta = min(Tm) &minus; 5°C</code>, max 68°C);{" "}
        <strong>Phusion</strong> uses Breslauer (1986) (
        <code>min(Tm) + 3°C</code> if both &gt;20 nt, else <code>min(Tm)</code>,
        max 72°C).
      </p>
      <p>
        <strong>Anneal Tm</strong> (3&prime; template-binding core) governs
        cycles 1&ndash;5; <strong>Full Tm</strong> applies once the 5&prime;
        tail is incorporated.
      </p>
      <p>
        <strong>HP / SD &Delta;G (kcal/mol):</strong> &ge;&minus;3 OK,
        &minus;3 to &minus;6 caution, &lt;&minus;6 strong structure.{" "}
        <strong>3&prime;!</strong> flags extensible 3&prime;-end primer-dimers.
      </p>
    </div>
  ),
  crispr: (
    <div className="space-y-1.5">
      <p>
        <strong>Doench RS2 (0&ndash;100)</strong> scores Cas9/Cas12a on-target
        cutting efficiency over the 30-nt context (4 bp upstream + 20-nt spacer
        + PAM + 3 bp downstream): <strong>&ge;65</strong> high,{" "}
        <strong>45&ndash;64</strong> moderate, <strong>&lt;45</strong> low.
      </p>
      <p>
        <strong>Local Spec (Construct-Local Only):</strong> checks &le;3
        mismatches <em>within the active construct</em>. Always validate
        genome-wide specificity (e.g., CRISPOR or Cas-OFFinder) before cellular
        editing.
      </p>
      <p>
        <strong>Pol III TTTT</strong> prematurely terminates U6/H1
        transcription. <strong>CBE</strong> (C&rarr;T) &amp;{" "}
        <strong>ABE</strong> (A&rarr;G) highlight editable bases in spacer
        positions 4&ndash;8.
      </p>
    </div>
  ),
  cai: (
    <div className="space-y-1.5">
      <p>
        <strong>CAI (Sharp &amp; Li, 1987)</strong> is the geometric mean of
        relative codon adaptiveness (<em>w<sub>ij</sub></em>, 0&ndash;1) for the
        chosen host organism; values <strong>&gt;0.80</strong> correlate with
        high heterologous expression.
      </p>
      <p>
        Optimizer also breaks homopolymers (<strong>&le;5 nt</strong>), smooths
        40-bp sliding GC content (<strong>35&ndash;65%</strong>) for IDT/Twist
        gene synthesis, and avoids forbidden restriction sites while preserving
        100% amino-acid identity.
      </p>
    </div>
  ),
  methylation: (
    <div className="space-y-1.5">
      <p>
        <strong>Dam</strong> (<code>GATC</code>) &amp; <strong>Dcm</strong> (
        <code>CCWGG</code>) methylate plasmid DNA in standard <em>E. coli</em>{" "}
        strains (DH5&alpha;, BL21). <strong>CpG</strong> (<code>CG</code>)
        occurs in mammalian genomic/methylated DNA.
      </p>
      <p>
        <strong>Red <code>*</code> (Blocked):</strong> enzyme cannot cut unless
        DNA is prepared in a <code>dam&minus;/dcm&minus;</code> strain (e.g.,
        JM110 / ER2925). <strong>Amber:</strong> cleavage impaired.
      </p>
      <p>
        <strong>Star Activity:</strong> non-specific cutting at high glycerol
        (&gt;5%), excess enzyme, or long digests (&gt;1 hr); prefer{" "}
        <strong>-HF</strong> enzymes when available.
      </p>
    </div>
  ),
  ferguson: (
    <div className="space-y-1.5">
      <p>
        <strong>Ogston / Ferguson Mobility</strong> models DNA migration by
        agarose gel percentage: <strong>0.7%</strong> resolves large bands
        (&gt;5 kb), <strong>1.0%</strong> general plasmids,{" "}
        <strong>2.0%</strong> small PCR/digest fragments (&lt;500 bp).
      </p>
      <p>
        Uncut circular plasmids migrate as fast compact{" "}
        <strong>Supercoiled (SC, ~0.72&times; apparent bp)</strong> and slow{" "}
        <strong>Nicked Open-Circular (OC, ~1.35&times; apparent bp)</strong>{" "}
        bands. Band brightness scales with DNA mass (bp &times; moles).
      </p>
    </div>
  ),
  sanger: (
    <div className="space-y-1.5">
      <p>
        <strong>Mott Trimming</strong> computes base error probability{" "}
        <code>p = 10^(-Q/10)</code> with cutoff 0.05 (&approx;Q13), shading
        low-quality 5&prime;/3&prime; ends outside <code>[trimStart, trimEnd)</code>.
      </p>
      <p>
        <strong>Q20</strong> = 99% accuracy; <strong>Q30</strong> = 99.9%
        accuracy. <strong>Mixed Peaks</strong> (&ge;25% secondary/primary peak
        ratio) use IUPAC codes: <code>R=A/G, Y=C/T, S=G/C, W=A/T, K=G/T, M=A/C</code>.
      </p>
      <p>
        <strong>Indel-Onset</strong> (&ge;5 mixed peaks within 10 bp) indicates
        a heterozygous CRISPR indel or mixed colony trace.
      </p>
    </div>
  ),
};

export interface NonDnaGuardProps {
  construct: Construct;
  panelName: string;
  theme: PanelThemeMode;
  allowRna?: boolean;
}

/**
 * Clean guard shown in DNA-only panels when viewing a Protein (or unsupported RNA) construct.
 */
export const NonDnaGuard: React.FC<NonDnaGuardProps> = ({
  construct,
  panelName,
  theme,
  allowRna = false,
}) => {
  const p = getPanelPalette(theme);
  const isProtein = construct.moleculeType === "protein";
  const isUnsupportedRna = !allowRna && construct.moleculeType === "RNA";

  if (!isProtein && !isUnsupportedRna) return null;

  return (
    <div className="flex h-full flex-col items-center justify-center p-5 text-center">
      <div
        className={`w-full max-w-[290px] rounded-xl border p-4 ${
          p.isDark
            ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
            : "border-amber-300 bg-amber-50 text-amber-900"
        }`}
      >
        <AlertTriangle
          className={`mx-auto mb-2 h-6 w-6 ${
            p.isDark ? "text-amber-300" : "text-amber-700"
          }`}
        />
        <h3 className="text-xs font-semibold">
          {panelName} requires a DNA construct
        </h3>
        <p className="mt-1.5 text-[11px] leading-relaxed opacity-90">
          <strong>{construct.name}</strong> is a{" "}
          <span className="font-mono font-semibold">{construct.moleculeType}</span>{" "}
          sequence ({construct.sequence.length.toLocaleString()}{" "}
          {isProtein ? "aa" : "nt"}).
          {isProtein
            ? " Open the Codon Opt tab to reverse-translate this protein into a codon-optimized dsDNA construct, or switch to a DNA plasmid in the Vault."
            : " Switch to a dsDNA/ssDNA construct for enzyme digests, primer design, Sanger verification, CRISPR guides, or agarose gels."}
        </p>
      </div>
    </div>
  );
};
