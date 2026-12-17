import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCopy,
  Dna,
  Edit3,
  ExternalLink,
  Kanban,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sheet,
  Snowflake,
  Trash2,
  User,
  X,
} from "lucide-react";
import {
  NotionClient,
  buildElnNotionPayload,
  rowsToGoogleSheetsTsv,
  type Construct,
  type VerificationReport,
} from "@pstash/bio-core";
import {
  createGoogleWorkspaceClient,
  createIntegrationTransport,
  loadGoogleOAuthSession,
} from "../../lib/ai-client";
import { useWorkbenchStore } from "../../store/workbench-store";
import { useModalFocusTrap } from "../common";

export const CAMPAIGN_STORAGE_KEY = "pstash.campaign.v1";

export const CAMPAIGN_STAGES = [
  "Designed",
  "Primers Ordered",
  "Assembled",
  "Transformed",
  "Sequencing Sent",
  "Verified",
  "-80°C Stocked",
] as const;

export type CampaignStage = (typeof CAMPAIGN_STAGES)[number];
export type CampaignPriority = "low" | "normal" | "high" | "urgent";

export interface CloningCampaignBoardProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface CampaignCard {
  id: string;
  constructId?: string;
  title: string;
  stage: CampaignStage;
  assignee: string;
  priority: CampaignPriority;
  freezerWell: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

const STAGE_META: Record<
  CampaignStage,
  { accent: string; badgeDark: string; badgeLight: string; shortHint: string }
> = {
  Designed: {
    accent: "bg-slate-400",
    badgeDark: "bg-slate-500/20 text-slate-300",
    badgeLight: "bg-slate-200 text-slate-700",
    shortHint: "In silico sequence finalized",
  },
  "Primers Ordered": {
    accent: "bg-sky-400",
    badgeDark: "bg-sky-500/20 text-sky-300",
    badgeLight: "bg-sky-100 text-sky-700",
    shortHint: "Oligos / gBlocks ordered",
  },
  Assembled: {
    accent: "bg-indigo-400",
    badgeDark: "bg-indigo-500/20 text-indigo-300",
    badgeLight: "bg-indigo-100 text-indigo-700",
    shortHint: "Gibson / Golden Gate / Lig",
  },
  Transformed: {
    accent: "bg-violet-400",
    badgeDark: "bg-violet-500/20 text-violet-300",
    badgeLight: "bg-violet-100 text-violet-700",
    shortHint: "Colonies picked & miniprepped",
  },
  "Sequencing Sent": {
    accent: "bg-amber-400",
    badgeDark: "bg-amber-500/20 text-amber-300",
    badgeLight: "bg-amber-100 text-amber-800",
    shortHint: "Sanger / whole-plasmid queued",
  },
  Verified: {
    accent: "bg-emerald-400",
    badgeDark: "bg-emerald-500/20 text-emerald-300",
    badgeLight: "bg-emerald-100 text-emerald-800",
    shortHint: "100% sequence match passed",
  },
  "-80°C Stocked": {
    accent: "bg-cyan-400",
    badgeDark: "bg-cyan-500/20 text-cyan-300",
    badgeLight: "bg-cyan-100 text-cyan-800",
    shortHint: "Glycerol stock archived",
  },
};

const PRIORITY_STYLES: Record<
  CampaignPriority,
  { label: string; dark: string; light: string }
> = {
  low: {
    label: "Low",
    dark: "bg-slate-700/70 text-slate-300",
    light: "bg-slate-100 text-slate-600",
  },
  normal: {
    label: "Normal",
    dark: "bg-sky-500/15 text-sky-300",
    light: "bg-sky-50 text-sky-700",
  },
  high: {
    label: "High",
    dark: "bg-amber-500/20 text-amber-300",
    light: "bg-amber-100 text-amber-800",
  },
  urgent: {
    label: "Urgent",
    dark: "bg-rose-500/20 text-rose-300",
    light: "bg-rose-100 text-rose-700",
  },
};

function isCampaignStage(val: unknown): val is CampaignStage {
  return typeof val === "string" && (CAMPAIGN_STAGES as readonly string[]).includes(val);
}

function isCampaignPriority(val: unknown): val is CampaignPriority {
  return val === "low" || val === "normal" || val === "high" || val === "urgent";
}

function stageIndex(stage: CampaignStage): number {
  return CAMPAIGN_STAGES.indexOf(stage);
}

function createSeedCardForConstruct(
  construct: Construct,
  verification: VerificationReport | undefined,
): CampaignCard {
  const now = new Date().toISOString();
  const isVerified = verification?.passed === true;
  return {
    id: `card-${construct.id}`,
    constructId: construct.id,
    title: construct.name,
    stage: isVerified ? "Verified" : "Designed",
    assignee: "",
    priority: "normal",
    freezerWell: "",
    notes: isVerified
      ? "Auto-advanced from passing Sanger verification report."
      : `${construct.sequence.length.toLocaleString()} bp ${construct.topology} (${construct.features.length} features)`,
    createdAt: now,
    updatedAt: now,
  };
}

function reconcileCardsWithVault(
  existing: CampaignCard[],
  constructs: Construct[],
  verificationReports: Record<string, VerificationReport>,
  seedMissing: boolean,
): CampaignCard[] {
  const verifiedStageIdx = stageIndex("Verified");
  let changed = false;

  const updated = existing.map((card) => {
    if (!card.constructId) return card;
    const report = verificationReports[card.constructId];
    const construct = constructs.find((c) => c.id === card.constructId);
    const nextTitle = construct?.name ?? card.title;
    const shouldAutoAdvance =
      report?.passed === true && stageIndex(card.stage) < verifiedStageIdx;

    if (shouldAutoAdvance || nextTitle !== card.title) {
      changed = true;
      return {
        ...card,
        title: nextTitle,
        stage: shouldAutoAdvance ? ("Verified" as CampaignStage) : card.stage,
        updatedAt: new Date().toISOString(),
      };
    }
    return card;
  });

  if (seedMissing) {
    const representedConstructIds = new Set(
      updated.map((c) => c.constructId).filter((id): id is string => Boolean(id)),
    );
    for (const construct of constructs) {
      if (!representedConstructIds.has(construct.id)) {
        updated.push(
          createSeedCardForConstruct(construct, verificationReports[construct.id]),
        );
        changed = true;
      }
    }
  }

  return changed ? updated : existing;
}

function loadInitialCards(
  constructs: Construct[],
  verificationReports: Record<string, VerificationReport>,
): CampaignCard[] {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(CAMPAIGN_STORAGE_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed
            .filter(
              (item): item is Record<string, unknown> =>
                Boolean(item) && typeof item === "object",
            )
            .map<CampaignCard>((item) => ({
              id:
                typeof item.id === "string" && item.id.trim()
                  ? item.id
                  : `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              constructId:
                typeof item.constructId === "string" ? item.constructId : undefined,
              title:
                typeof item.title === "string" && item.title.trim()
                  ? item.title
                  : "Untitled Construct",
              stage: isCampaignStage(item.stage) ? item.stage : "Designed",
              assignee: typeof item.assignee === "string" ? item.assignee : "",
              priority: isCampaignPriority(item.priority) ? item.priority : "normal",
              freezerWell: typeof item.freezerWell === "string" ? item.freezerWell : "",
              notes: typeof item.notes === "string" ? item.notes : "",
              createdAt:
                typeof item.createdAt === "string"
                  ? item.createdAt
                  : new Date().toISOString(),
              updatedAt:
                typeof item.updatedAt === "string"
                  ? item.updatedAt
                  : new Date().toISOString(),
            }));
          return reconcileCardsWithVault(valid, constructs, verificationReports, false);
        }
      }
    } catch {
      // Fall through to auto-seeding from vault constructs
    }
  }

  return constructs.map((c) =>
    createSeedCardForConstruct(c, verificationReports[c.id]),
  );
}

function buildCampaignRows(
  cards: CampaignCard[],
  constructMap: Map<string, Construct>,
  verificationReports: Record<string, VerificationReport>,
): string[][] {
  const header = [
    "Construct",
    "Stage",
    "Priority",
    "Assignee",
    "Freezer Box Well",
    "Length (bp)",
    "Verification",
    "Notes",
    "Updated",
  ];

  const sorted = [...cards].sort(
    (a, b) => stageIndex(a.stage) - stageIndex(b.stage) || a.title.localeCompare(b.title),
  );

  const rows = sorted.map((card) => {
    const construct = card.constructId ? constructMap.get(card.constructId) : undefined;
    const report = card.constructId ? verificationReports[card.constructId] : undefined;
    const verificationStatus = report
      ? report.passed
        ? "Passed"
        : "Discrepancies"
      : "Unverified";

    return [
      card.title,
      card.stage,
      PRIORITY_STYLES[card.priority].label,
      card.assignee || "-",
      card.freezerWell || "-",
      construct ? String(construct.sequence.length) : "-",
      verificationStatus,
      card.notes.replace(/\r?\n/g, " ").trim() || "-",
      card.updatedAt.slice(0, 10),
    ];
  });

  return [header, ...rows];
}

function buildCampaignNotionMarkdown(
  cards: CampaignCard[],
  constructMap: Map<string, Construct>,
  verificationReports: Record<string, VerificationReport>,
): string {
  const total = cards.length;
  const completedCount = cards.filter(
    (c) => c.stage === "Verified" || c.stage === "-80°C Stocked",
  ).length;
  const pct = total > 0 ? Math.round((completedCount / total) * 100) : 0;

  const lines: string[] = [
    `> **pStash Cloning Campaign Board** · ${total} constructs tracked · ${completedCount}/${total} (${pct}%) Verified or -80°C Stocked · Exported ${new Date().toISOString().slice(0, 10)}`,
    "",
    "## Pipeline Summary",
    "",
  ];

  for (const stage of CAMPAIGN_STAGES) {
    const count = cards.filter((c) => c.stage === stage).length;
    lines.push(`- **${stage}**: ${count}`);
  }

  lines.push(
    "",
    "## Construct Tracker",
    "",
    "| Construct | Stage | Priority | Assignee | Freezer Well | Length (bp) | Verification | Notes |",
    "|---|---|---|---|---|---|---|---|",
  );

  const rows = buildCampaignRows(cards, constructMap, verificationReports).slice(1);
  for (const r of rows) {
    const escaped = r.slice(0, 8).map((cell) => cell.replace(/\|/g, "\\|"));
    lines.push(`| ${escaped.join(" | ")} |`);
  }

  return lines.join("\n");
}

interface CardEditorDraft {
  id: string | null; // null = creating new card
  constructId: string;
  title: string;
  stage: CampaignStage;
  assignee: string;
  priority: CampaignPriority;
  freezerWell: string;
  notes: string;
}

export const CloningCampaignBoard: React.FC<CloningCampaignBoardProps> = ({
  isOpen,
  onClose,
}) => {
  const theme = useWorkbenchStore((s) => s.theme);
  const constructs = useWorkbenchStore((s) => s.constructs);
  const verificationReports = useWorkbenchStore((s) => s.verificationReports);
  const notionConfig = useWorkbenchStore((s) => s.notionConfig);
  const googleConfig = useWorkbenchStore((s) => s.googleConfig);
  const setGoogleConfig = useWorkbenchStore((s) => s.setGoogleConfig);
  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const isDark = theme === "dark";
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  useModalFocusTrap(isOpen, dialogRef, onClose);

  const [cards, setCards] = useState<CampaignCard[]>(() =>
    loadInitialCards(constructs, verificationReports),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<CampaignPriority | "all">("all");
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<CampaignStage | null>(null);
  const [editorDraft, setEditorDraft] = useState<CardEditorDraft | null>(null);
  const [syncBusy, setSyncBusy] = useState<"notion" | "sheets" | null>(null);

  const constructMap = useMemo(() => {
    const map = new Map<string, Construct>();
    for (const c of constructs) map.set(c.id, c);
    return map;
  }, [constructs]);

  // Auto-advance any construct whose verificationReports[id]?.passed === true to Verified,
  // and auto-seed new vault constructs when the board is opened or constructs/reports update.
  useEffect(() => {
    setCards((prev) =>
      reconcileCardsWithVault(prev, constructs, verificationReports, prev.length === 0),
    );
  }, [constructs, verificationReports]);

  // Persist campaign board under pstash.campaign.v1
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(cards));
    } catch {
      // Ignore storage quota errors
    }
  }, [cards]);

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((card) => {
      if (priorityFilter !== "all" && card.priority !== priorityFilter) return false;
      if (q) {
        const hay = `${card.title} ${card.assignee} ${card.freezerWell} ${card.notes} ${card.stage}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cards, searchQuery, priorityFilter]);

  const stats = useMemo(() => {
    const total = cards.length;
    const verifiedOrStocked = cards.filter(
      (c) => c.stage === "Verified" || c.stage === "-80°C Stocked",
    ).length;
    const stocked = cards.filter((c) => c.stage === "-80°C Stocked").length;
    const pct = total > 0 ? Math.round((verifiedOrStocked / total) * 100) : 0;
    return { total, verifiedOrStocked, stocked, pct };
  }, [cards]);

  const handleMoveStage = (cardId: string, targetStage: CampaignStage) => {
    setCards((prev) =>
      prev.map((c) =>
        c.id === cardId
          ? { ...c, stage: targetStage, updatedAt: new Date().toISOString() }
          : c,
      ),
    );
  };

  const handleStepStage = (cardId: string, delta: -1 | 1) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.id !== cardId) return c;
        const idx = stageIndex(c.stage);
        const nextIdx = Math.max(0, Math.min(CAMPAIGN_STAGES.length - 1, idx + delta));
        if (nextIdx === idx) return c;
        return {
          ...c,
          stage: CAMPAIGN_STAGES[nextIdx],
          updatedAt: new Date().toISOString(),
        };
      }),
    );
  };

  const handleDeleteCard = (cardId: string) => {
    setCards((prev) => prev.filter((c) => c.id !== cardId));
    if (editorDraft?.id === cardId) setEditorDraft(null);
  };

  const handleSyncVaultConstructs = () => {
    const beforeCount = cards.length;
    const next = reconcileCardsWithVault(cards, constructs, verificationReports, true);
    setCards(next);
    const added = Math.max(0, next.length - beforeCount);
    addToast({
      kind: "success",
      title: "Synced campaign with vault",
      description:
        added > 0
          ? `Added ${added} construct(s) & checked Sanger verification status`
          : "All vault constructs synced & verified constructs advanced",
    });
  };

  const openNewCardEditor = (defaultStage: CampaignStage = "Designed") => {
    setEditorDraft({
      id: null,
      constructId: "",
      title: "",
      stage: defaultStage,
      assignee: "",
      priority: "normal",
      freezerWell: "",
      notes: "",
    });
  };

  const openEditCardEditor = (card: CampaignCard) => {
    setEditorDraft({
      id: card.id,
      constructId: card.constructId ?? "",
      title: card.title,
      stage: card.stage,
      assignee: card.assignee,
      priority: card.priority,
      freezerWell: card.freezerWell,
      notes: card.notes,
    });
  };

  const handleSaveEditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const trimmedTitle = editorDraft.title.trim();
    if (!trimmedTitle) {
      addToast({ kind: "warning", title: "Enter a construct or card title" });
      return;
    }
    const now = new Date().toISOString();
    const linkedConstructId = editorDraft.constructId.trim() || undefined;
    const autoStage: CampaignStage =
      linkedConstructId &&
      verificationReports[linkedConstructId]?.passed === true &&
      stageIndex(editorDraft.stage) < stageIndex("Verified")
        ? "Verified"
        : editorDraft.stage;

    if (editorDraft.id === null) {
      const created: CampaignCard = {
        id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        constructId: linkedConstructId,
        title: trimmedTitle,
        stage: autoStage,
        assignee: editorDraft.assignee.trim(),
        priority: editorDraft.priority,
        freezerWell: editorDraft.freezerWell.trim(),
        notes: editorDraft.notes.trim(),
        createdAt: now,
        updatedAt: now,
      };
      setCards((prev) => [...prev, created]);
      addToast({
        kind: "success",
        title: `Added "${created.title}" to ${created.stage}`,
      });
    } else {
      setCards((prev) =>
        prev.map((c) =>
          c.id === editorDraft.id
            ? {
                ...c,
                constructId: linkedConstructId,
                title: trimmedTitle,
                stage: autoStage,
                assignee: editorDraft.assignee.trim(),
                priority: editorDraft.priority,
                freezerWell: editorDraft.freezerWell.trim(),
                notes: editorDraft.notes.trim(),
                updatedAt: now,
              }
            : c,
        ),
      );
      addToast({ kind: "success", title: `Updated "${trimmedTitle}"` });
    }
    setEditorDraft(null);
  };

  const handlePushToNotion = async () => {
    const title = `Cloning Campaign Board (${new Date().toISOString().slice(0, 10)})`;
    const markdown = buildCampaignNotionMarkdown(
      cards,
      constructMap,
      verificationReports,
    );

    if (!notionConfig.token || !notionConfig.defaultParentId) {
      await copyToClipboard(
        `# ${title}\n\n${markdown}`,
        "Campaign Board Notion Markdown (configure Notion token + parent in Settings for 1-click API push)",
      );
      return;
    }

    setSyncBusy("notion");
    try {
      const client = new NotionClient(
        notionConfig.token,
        createIntegrationTransport(),
      );
      const parent =
        notionConfig.defaultParentType === "database"
          ? { database_id: notionConfig.defaultParentId }
          : { page_id: notionConfig.defaultParentId };
      const payload = buildElnNotionPayload(title, markdown, parent);
      const res = await client.pushPage(payload);
      addToast({
        kind: "success",
        title: "Pushed Campaign Board to Notion",
        description: `${res.title} (${res.blockCount} blocks synced)`,
      });
    } catch (err) {
      addToast({
        kind: "error",
        title: "Notion campaign push failed",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleCopySheetsTsv = async () => {
    const rows = buildCampaignRows(cards, constructMap, verificationReports);
    const tsv = rowsToGoogleSheetsTsv(rows);
    await copyToClipboard(
      tsv,
      "Cloning Campaign TSV (paste into Google Sheets A1)",
    );
  };

  const handleSyncGoogleSheets = async () => {
    const rows = buildCampaignRows(cards, constructMap, verificationReports);
    if (!googleConfig.accessToken && !loadGoogleOAuthSession().refreshToken) {
      await copyToClipboard(
        rowsToGoogleSheetsTsv(rows),
        "Cloning Campaign TSV (add Google OAuth token in Settings for direct Google Sheets sync)",
      );
      return;
    }

    setSyncBusy("sheets");
    try {
      const client = createGoogleWorkspaceClient(googleConfig.accessToken, {
        onTokenRefreshed: (accessToken, expiresAt) =>
          setGoogleConfig({
            accessToken,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
          }),
      });
      const res = googleConfig.defaultSpreadsheetId
        ? await client.appendGoogleSheetRows(
            googleConfig.defaultSpreadsheetId,
            "A1",
            rows.slice(1),
          )
        : await client.createGoogleSheet(
            `pStash Cloning Campaign (${new Date().toISOString().slice(0, 10)})`,
            "Campaign",
            rows,
          );
      addToast({
        kind: "success",
        title: `Synced ${res.updatedRows} campaign row(s) to Google Sheets`,
        description: res.spreadsheetUrl,
      });
    } catch (err) {
      addToast({
        kind: "error",
        title: "Google Sheets sync failed",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  if (!isOpen) return null;

  const shellClass = isDark
    ? "bg-[#0D1017] text-slate-100 border border-white/[0.1] shadow-2xl"
    : "bg-white text-slate-900 border border-slate-200 shadow-2xl";
  const headerClass = isDark
    ? "border-white/[0.08] bg-[#10141F]"
    : "border-slate-200 bg-slate-50/90";
  const columnClass = isDark
    ? "bg-[#121622] border border-white/[0.07]"
    : "bg-slate-50/90 border border-slate-200";
  const cardClass = isDark
    ? "bg-[#181D2C] border border-white/[0.08] hover:border-indigo-400/40"
    : "bg-white border border-slate-200 hover:border-indigo-300 shadow-xs";
  const inputClass = isDark
    ? "h-8 px-2.5 rounded-lg border border-white/[0.1] bg-[#0B0D12] text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-indigo-500"
    : "h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-indigo-500";
  const secondaryBtn = isDark
    ? "border border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]"
    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100";
  const mutedText = isDark ? "text-slate-400" : "text-slate-500";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-2 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex h-[92vh] w-full max-w-[1480px] flex-col overflow-hidden rounded-2xl ${shellClass}`}
      >
        {/* Header */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 ${headerClass}`}
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Kanban className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={titleId} className="text-sm font-bold tracking-tight">
                  Multi-Construct Cloning Campaign Board
                </h2>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                    isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  {stats.verifiedOrStocked}/{stats.total} Verified+ ({stats.pct}%)
                </span>
                {stats.stocked > 0 && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      isDark
                        ? "bg-cyan-500/15 text-cyan-300"
                        : "bg-cyan-100 text-cyan-800"
                    }`}
                  >
                    <Snowflake className="h-3 w-3" />
                    {stats.stocked} in -80°C
                  </span>
                )}
              </div>
              <p className={`text-[11px] ${mutedText}`}>
                7-stage wet-lab pipeline · Auto-advances Sanger-verified constructs · Saved locally
              </p>
            </div>
          </div>

          {/* Integrations & Primary Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => openNewCardEditor("Designed")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Card
            </button>

            <button
              type="button"
              onClick={handleSyncVaultConstructs}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${secondaryBtn}`}
              title="Seed any new vault constructs and re-check Sanger verification reports"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync Vault
            </button>

            <button
              type="button"
              onClick={() => void handlePushToNotion()}
              disabled={syncBusy !== null}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${secondaryBtn}`}
              title={
                notionConfig.token && notionConfig.defaultParentId
                  ? "Push campaign board directly to Notion via API"
                  : "Copy Notion-formatted Markdown (configure Notion in Settings for 1-click API push)"
              }
            >
              {syncBusy === "notion" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
              )}
              Push to Notion
            </button>

            <button
              type="button"
              onClick={() => void handleCopySheetsTsv()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${secondaryBtn}`}
              title="Copy campaign table as TSV ready to paste into Google Sheets A1"
            >
              <ClipboardCopy className="h-3.5 w-3.5 text-emerald-400" />
              Copy TSV
            </button>

            <button
              type="button"
              onClick={() => void handleSyncGoogleSheets()}
              disabled={syncBusy !== null}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${secondaryBtn}`}
              title={
                googleConfig.accessToken || loadGoogleOAuthSession().refreshToken
                  ? "Create or append campaign rows directly in Google Sheets"
                  : "Copy Sheets TSV (configure Google OAuth token in Settings for direct API sync)"
              }
            >
              {syncBusy === "sheets" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sheet className="h-3.5 w-3.5 text-emerald-400" />
              )}
              Sync Google Sheets
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close cloning campaign board"
              className={`ml-1 rounded-lg p-1.5 transition-colors ${
                isDark
                  ? "text-slate-400 hover:bg-white/[0.08] hover:text-white"
                  : "text-slate-500 hover:bg-slate-200 hover:text-slate-900"
              }`}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter & Progress Strip */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2 ${
            isDark ? "border-white/[0.06] bg-[#0F131D]" : "border-slate-200 bg-white"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search construct, assignee, freezer well…"
                className={`w-64 pl-7 ${inputClass}`}
              />
            </div>

            <div className="flex items-center gap-1">
              {(["all", "urgent", "high", "normal", "low"] as const).map((prio) => (
                <button
                  key={prio}
                  type="button"
                  onClick={() => setPriorityFilter(prio)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium capitalize transition-colors ${
                    priorityFilter === prio
                      ? "bg-indigo-600 text-white"
                      : isDark
                        ? "bg-white/[0.05] text-slate-300 hover:bg-white/[0.1]"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {prio}
                </button>
              ))}
            </div>
          </div>

          {/* Campaign Completion Bar */}
          <div className="flex items-center gap-2.5 min-w-[200px]">
            <span className={`text-[11px] ${mutedText}`}>Campaign Progress</span>
            <div
              className={`h-2 w-32 overflow-hidden rounded-full ${
                isDark ? "bg-white/[0.08]" : "bg-slate-200"
              }`}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-300"
                style={{ width: `${stats.pct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] font-semibold">{stats.pct}%</span>
          </div>
        </div>

        {/* Main Kanban Board + Optional Right Card Editor */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 7-Stage Kanban Columns */}
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden p-3.5">
            {CAMPAIGN_STAGES.map((stage, stageIdx) => {
              const stageCards = filteredCards.filter((c) => c.stage === stage);
              const meta = STAGE_META[stage];
              const isDropTarget = dragOverStage === stage;

              return (
                <div
                  key={stage}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverStage !== stage) setDragOverStage(stage);
                  }}
                  onDragLeave={() => {
                    if (dragOverStage === stage) setDragOverStage(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const droppedId =
                      e.dataTransfer.getData("text/plain") || draggingCardId;
                    if (droppedId) handleMoveStage(droppedId, stage);
                    setDraggingCardId(null);
                    setDragOverStage(null);
                  }}
                  className={`flex h-full w-[250px] shrink-0 flex-col rounded-xl transition-colors ${columnClass} ${
                    isDropTarget
                      ? isDark
                        ? "ring-2 ring-indigo-500 bg-indigo-500/10"
                        : "ring-2 ring-indigo-500 bg-indigo-50/70"
                      : ""
                  }`}
                >
                  {/* Column Header */}
                  <div
                    className={`border-b px-3 py-2.5 ${
                      isDark ? "border-white/[0.06]" : "border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${meta.accent}`} />
                        <h3 className="truncate text-xs font-bold">{stage}</h3>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            isDark ? meta.badgeDark : meta.badgeLight
                          }`}
                        >
                          {stageCards.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => openNewCardEditor(stage)}
                          aria-label={`Add card to ${stage}`}
                          title={`Add card to ${stage}`}
                          className={`rounded p-0.5 transition-colors ${
                            isDark
                              ? "text-slate-400 hover:bg-white/[0.08] hover:text-white"
                              : "text-slate-500 hover:bg-slate-200 hover:text-slate-900"
                          }`}
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className={`mt-0.5 truncate text-[10px] ${mutedText}`}>
                      {meta.shortHint}
                    </p>
                  </div>

                  {/* Column Cards */}
                  <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-2">
                    {stageCards.length === 0 ? (
                      <div
                        className={`rounded-lg border border-dashed px-2.5 py-5 text-center text-[11px] ${
                          isDark
                            ? "border-white/[0.08] text-slate-600"
                            : "border-slate-200 text-slate-400"
                        }`}
                      >
                        Drop constructs here
                      </div>
                    ) : (
                      stageCards.map((card) => {
                        const linked = card.constructId
                          ? constructMap.get(card.constructId)
                          : undefined;
                        const report = card.constructId
                          ? verificationReports[card.constructId]
                          : undefined;
                        const prio = PRIORITY_STYLES[card.priority];
                        const isSelectedForEdit = editorDraft?.id === card.id;

                        return (
                          <div
                            key={card.id}
                            draggable
                            onDragStart={(e) => {
                              setDraggingCardId(card.id);
                              e.dataTransfer.setData("text/plain", card.id);
                              e.dataTransfer.effectAllowed = "move";
                            }}
                            onDragEnd={() => {
                              setDraggingCardId(null);
                              setDragOverStage(null);
                            }}
                            className={`group rounded-lg p-2.5 space-y-2 cursor-grab active:cursor-grabbing transition-all ${cardClass} ${
                              isSelectedForEdit ? "ring-2 ring-indigo-500" : ""
                            } ${draggingCardId === card.id ? "opacity-50" : ""}`}
                          >
                            {/* Card Title & Priority */}
                            <div className="flex items-start justify-between gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditCardEditor(card)}
                                className="text-left text-xs font-semibold leading-snug hover:text-indigo-400 transition-colors break-words"
                              >
                                {card.title}
                              </button>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                                  isDark ? prio.dark : prio.light
                                }`}
                              >
                                {prio.label}
                              </span>
                            </div>

                            {/* Linked Construct & Verification Status */}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {linked && (
                                <span
                                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                    isDark
                                      ? "bg-white/[0.05] text-slate-300"
                                      : "bg-slate-100 text-slate-600"
                                  }`}
                                >
                                  <Dna className="h-2.5 w-2.5 text-indigo-400" />
                                  {linked.sequence.length.toLocaleString()} bp
                                </span>
                              )}

                              {report && (
                                <span
                                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    report.passed
                                      ? isDark
                                        ? "bg-emerald-500/15 text-emerald-300"
                                        : "bg-emerald-100 text-emerald-800"
                                      : isDark
                                        ? "bg-amber-500/15 text-amber-300"
                                        : "bg-amber-100 text-amber-800"
                                  }`}
                                >
                                  {report.passed ? (
                                    <CheckCircle2 className="h-2.5 w-2.5" />
                                  ) : (
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                  )}
                                  {report.passed ? "Sanger Passed" : "Check Trace"}
                                </span>
                              )}
                            </div>

                            {/* Assignee & Freezer Box Well */}
                            {(card.assignee || card.freezerWell) && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                {card.assignee && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                                      isDark
                                        ? "bg-white/[0.05] text-slate-300"
                                        : "bg-slate-100 text-slate-700"
                                    }`}
                                  >
                                    <User className="h-2.5 w-2.5 text-slate-400" />
                                    {card.assignee}
                                  </span>
                                )}
                                {card.freezerWell && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono ${
                                      isDark
                                        ? "bg-cyan-500/15 text-cyan-300"
                                        : "bg-cyan-50 text-cyan-800"
                                    }`}
                                  >
                                    <Snowflake className="h-2.5 w-2.5" />
                                    {card.freezerWell}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* Notes Preview */}
                            {card.notes && (
                              <p className={`line-clamp-2 text-[11px] leading-snug ${mutedText}`}>
                                {card.notes}
                              </p>
                            )}

                            {/* Card Action Bar */}
                            <div
                              className={`flex items-center justify-between border-t pt-1.5 ${
                                isDark ? "border-white/[0.06]" : "border-slate-100"
                              }`}
                            >
                              <div className="flex items-center gap-0.5">
                                <button
                                  type="button"
                                  disabled={stageIdx === 0}
                                  onClick={() => handleStepStage(card.id, -1)}
                                  aria-label={`Move ${card.title} to previous stage`}
                                  title="Move to previous stage"
                                  className={`rounded p-1 transition-colors disabled:opacity-25 ${
                                    isDark
                                      ? "hover:bg-white/[0.08] text-slate-300"
                                      : "hover:bg-slate-100 text-slate-600"
                                  }`}
                                >
                                  <ArrowLeft className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={stageIdx === CAMPAIGN_STAGES.length - 1}
                                  onClick={() => handleStepStage(card.id, 1)}
                                  aria-label={`Advance ${card.title} to next stage`}
                                  title="Advance to next stage"
                                  className={`rounded p-1 transition-colors disabled:opacity-25 ${
                                    isDark
                                      ? "hover:bg-white/[0.08] text-slate-300"
                                      : "hover:bg-slate-100 text-slate-600"
                                  }`}
                                >
                                  <ArrowRight className="h-3 w-3" />
                                </button>
                              </div>

                              <div className="flex items-center gap-0.5">
                                {linked && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      selectConstruct(linked.id);
                                      onClose();
                                    }}
                                    title="Open construct in workbench"
                                    aria-label={`Open ${linked.name}`}
                                    className={`rounded p-1 transition-colors ${
                                      isDark
                                        ? "text-slate-400 hover:bg-indigo-500/20 hover:text-indigo-300"
                                        : "text-slate-500 hover:bg-indigo-50 hover:text-indigo-700"
                                    }`}
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openEditCardEditor(card)}
                                  title="Edit card details"
                                  aria-label={`Edit ${card.title}`}
                                  className={`rounded p-1 transition-colors ${
                                    isDark
                                      ? "text-slate-400 hover:bg-white/[0.08] hover:text-white"
                                      : "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                                  }`}
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCard(card.id)}
                                  title="Remove card"
                                  aria-label={`Remove ${card.title}`}
                                  className={`rounded p-1 transition-colors ${
                                    isDark
                                      ? "text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                                      : "text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                  }`}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Inspector Drawer for Adding / Annotating a Card */}
          {editorDraft && (
            <form
              onSubmit={handleSaveEditor}
              className={`flex w-full max-w-[330px] shrink-0 flex-col border-l p-4 overflow-y-auto space-y-3 ${
                isDark
                  ? "border-white/[0.08] bg-[#10141F]"
                  : "border-slate-200 bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold">
                  {editorDraft.id === null ? "Add Campaign Card" : "Annotate Campaign Card"}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditorDraft(null)}
                  aria-label="Close card editor"
                  className={`rounded p-1 ${mutedText} hover:text-indigo-400`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div>
                <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                  Link Vault Construct (optional)
                </label>
                <select
                  value={editorDraft.constructId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const match = constructMap.get(nextId);
                    setEditorDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            constructId: nextId,
                            title:
                              match && (!prev.title.trim() || prev.id === null)
                                ? match.name
                                : prev.title,
                            stage:
                              nextId &&
                              verificationReports[nextId]?.passed === true &&
                              stageIndex(prev.stage) < stageIndex("Verified")
                                ? "Verified"
                                : prev.stage,
                          }
                        : null,
                    );
                  }}
                  className={`w-full ${inputClass}`}
                >
                  <option value="">— Custom / planned construct —</option>
                  {constructs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.sequence.length.toLocaleString()} bp)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                  Construct / Card Name *
                </label>
                <input
                  type="text"
                  required
                  value={editorDraft.title}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, title: e.target.value } : null,
                    )
                  }
                  placeholder="e.g. pET28a-mCherry-His6"
                  className={`w-full ${inputClass}`}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                    Wet-Lab Stage
                  </label>
                  <select
                    value={editorDraft.stage}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev
                          ? { ...prev, stage: e.target.value as CampaignStage }
                          : null,
                      )
                    }
                    className={`w-full ${inputClass}`}
                  >
                    {CAMPAIGN_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                    Priority
                  </label>
                  <select
                    value={editorDraft.priority}
                    onChange={(e) =>
                      setEditorDraft((prev) =>
                        prev
                          ? { ...prev, priority: e.target.value as CampaignPriority }
                          : null,
                      )
                    }
                    className={`w-full ${inputClass}`}
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              <div>
                <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                  Assignee
                </label>
                <input
                  type="text"
                  value={editorDraft.assignee}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, assignee: e.target.value } : null,
                    )
                  }
                  placeholder="e.g. Dr. Maya Lin"
                  className={`w-full ${inputClass}`}
                />
              </div>

              <div>
                <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                  Freezer Box Well (-80°C)
                </label>
                <input
                  type="text"
                  value={editorDraft.freezerWell}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, freezerWell: e.target.value } : null,
                    )
                  }
                  placeholder="e.g. Box-A1 / B04"
                  className={`w-full font-mono ${inputClass}`}
                />
              </div>

              <div>
                <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                  Cloning Notes
                </label>
                <textarea
                  rows={4}
                  value={editorDraft.notes}
                  onChange={(e) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, notes: e.target.value } : null,
                    )
                  }
                  placeholder="PCR annealing temp, colony counts, Sanger trace ID, antibiotic selection…"
                  className={`w-full rounded-lg border p-2 text-xs outline-none focus:border-indigo-500 ${
                    isDark
                      ? "border-white/[0.1] bg-[#0B0D12] text-slate-100 placeholder:text-slate-500"
                      : "border-slate-300 bg-white text-slate-900 placeholder:text-slate-400"
                  }`}
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditorDraft(null)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${secondaryBtn}`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 transition-colors"
                >
                  {editorDraft.id === null ? "Create Card" : "Save Changes"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
