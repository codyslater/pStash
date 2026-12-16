import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AtSign,
  CheckCircle2,
  Circle,
  Crosshair,
  MessageSquare,
  MessageSquarePlus,
  Plug,
  PlugZap,
  Radio,
  Reply,
  Search,
  Send,
  Trash2,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import {
  BrowserLocalOutboxStorage,
  PstashSyncClient,
  type PresenceEntry,
} from "@pstash/sync-client";
import type { Construct } from "@pstash/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";
import { useModalFocusTrap } from "../common";

export const COMMENTS_STORAGE_KEY = "pstash.comments.v1";
const COLLAB_PREFS_STORAGE_KEY = "pstash.collab.prefs.v1";
const DEFAULT_SYNC_WS_URL = "ws://127.0.0.1:47830";

export interface MultiplayerPresenceBarProps {
  isOpen: boolean;
  onClose: () => void;
}

export interface SequenceCommentReply {
  id: string;
  author: string;
  body: string;
  mentions: string[];
  createdAt: string;
}

export interface PinnedSequenceComment {
  id: string;
  constructId: string;
  constructName: string;
  /** 0-based inclusive start coordinate (compatible with `selectRange`). */
  start: number;
  /** 0-based exclusive end coordinate (compatible with `selectRange`). */
  end: number;
  author: string;
  body: string;
  mentions: string[];
  resolved: boolean;
  createdAt: string;
  replies: SequenceCommentReply[];
}

type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";

interface RoomMemberView {
  id: string;
  displayName: string;
  handle: string;
  roleLabel: string;
  color: string;
  isSelf?: boolean;
  isPreview?: boolean;
  cursorBp?: number;
  selection?: { start: number; end: number };
  lastSeenAt: string;
}

interface CollabPrefs {
  wsUrl: string;
  workspaceId: string;
  displayName: string;
  token: string;
}

const AVATAR_PALETTE = [
  "#6366F1", // indigo
  "#0EA5E9", // sky
  "#10B981", // emerald
  "#F59E0B", // amber
  "#EC4899", // pink
  "#8B5CF6", // violet
  "#14B8A6", // teal
  "#F97316", // orange
];

function hashColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function getInitials(name: string): string {
  const parts = name
    .replace(/^(Dr\.|Prof\.)\s+/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "??";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function toHandle(name: string): string {
  const cleaned = name
    .replace(/^(Dr\.|Prof\.)\s+/i, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".");
  return cleaned.replace(/^\.+|\.+$/g, "") || "scientist";
}

function extractMentions(text: string): string[] {
  const matches = text.match(/@([a-zA-Z0-9_.-]{2,32})/g);
  if (!matches) return [];
  const unique = new Set<string>();
  for (const m of matches) {
    unique.add(m.slice(1).toLowerCase());
  }
  return Array.from(unique);
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "just now";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function renderCommentTextWithMentions(body: string, isDark: boolean): React.ReactNode {
  const tokens = body.split(/(@[a-zA-Z0-9_.-]{2,32})/g);
  return tokens.map((tok, idx) => {
    if (/^@[a-zA-Z0-9_.-]{2,32}$/.test(tok)) {
      return (
        <span
          key={idx}
          className={`inline-flex items-center rounded px-1 py-0.2 font-medium ${
            isDark
              ? "bg-indigo-500/20 text-indigo-300"
              : "bg-indigo-100 text-indigo-700"
          }`}
        >
          {tok}
        </span>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

function loadCollabPrefs(): CollabPrefs {
  const fallback: CollabPrefs = {
    wsUrl: DEFAULT_SYNC_WS_URL,
    workspaceId: "cloning-lab-main",
    displayName: "You (Lead Cloner)",
    token: "dev-local-token",
  };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(COLLAB_PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CollabPrefs>;
    return {
      wsUrl: typeof parsed.wsUrl === "string" && parsed.wsUrl.trim() ? parsed.wsUrl : fallback.wsUrl,
      workspaceId:
        typeof parsed.workspaceId === "string" && parsed.workspaceId.trim()
          ? parsed.workspaceId
          : fallback.workspaceId,
      displayName:
        typeof parsed.displayName === "string" && parsed.displayName.trim()
          ? parsed.displayName
          : fallback.displayName,
      token: typeof parsed.token === "string" ? parsed.token : fallback.token,
    };
  } catch {
    return fallback;
  }
}

function saveCollabPrefs(prefs: CollabPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(COLLAB_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

function buildSeedComments(constructs: Construct[]): PinnedSequenceComment[] {
  const first = constructs[0];
  if (!first || first.sequence.length === 0) return [];
  const firstFeature = first.features[0];
  const featSeg = firstFeature?.segments?.[0];
  const start = featSeg ? Math.max(0, featSeg.start) : 0;
  const end = featSeg
    ? Math.min(first.sequence.length, Math.max(featSeg.start + 1, featSeg.end))
    : Math.min(first.sequence.length, 60);

  return [
    {
      id: `cmt-seed-${first.id}`,
      constructId: first.id,
      constructName: first.name,
      start,
      end,
      author: "Dr. Maya Lin",
      body: `Please verify reading frame & junction across ${firstFeature ? firstFeature.name : "this region"} before ordering oligos @alex.patel`,
      mentions: ["alex.patel"],
      resolved: false,
      createdAt: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
      replies: [
        {
          id: `rep-seed-${first.id}`,
          author: "Alex Patel",
          body: "Checked in silico — Tm is balanced at 61.4°C with zero secondary hairpins @maya.lin",
          mentions: ["maya.lin"],
          createdAt: new Date(Date.now() - 1000 * 60 * 7).toISOString(),
        },
      ],
    },
  ];
}

function loadComments(constructs: Construct[]): PinnedSequenceComment[] {
  if (typeof window === "undefined") return buildSeedComments(constructs);
  try {
    const raw = window.localStorage.getItem(COMMENTS_STORAGE_KEY);
    if (raw === null) {
      const seeded = buildSeedComments(constructs);
      try {
        window.localStorage.setItem(COMMENTS_STORAGE_KEY, JSON.stringify(seeded));
      } catch {
        // Ignore storage write errors
      }
      return seeded;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PinnedSequenceComment =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.constructId === "string" &&
        typeof item.start === "number" &&
        typeof item.end === "number" &&
        typeof item.body === "string",
    );
  } catch {
    return [];
  }
}

function deriveHttpBaseUrl(wsUrl: string): string {
  const trimmed = wsUrl.trim().replace(/\/ws\/?$/, "");
  if (trimmed.startsWith("wss://")) return `https://${trimmed.slice(6)}`;
  if (trimmed.startsWith("ws://")) return `http://${trimmed.slice(5)}`;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  return `http://${trimmed}`;
}

export const MultiplayerPresenceBar: React.FC<MultiplayerPresenceBarProps> = ({
  isOpen,
  onClose,
}) => {
  const theme = useWorkbenchStore((s) => s.theme);
  const constructs = useWorkbenchStore((s) => s.constructs);
  const activeConstructId = useWorkbenchStore((s) => s.activeConstructId);
  const selection = useWorkbenchStore((s) => s.selection);
  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const isDark = theme === "dark";
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const clientIdRef = useRef<string>(
    `web-${Math.random().toString(36).slice(2, 10)}`,
  );
  const syncClientRef = useRef<PstashSyncClient | null>(null);

  useModalFocusTrap(isOpen, dialogRef, onClose);

  const [prefs, setPrefs] = useState<CollabPrefs>(() => loadCollabPrefs());
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("disconnected");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [livePresence, setLivePresence] = useState<PresenceEntry[]>([]);

  const [comments, setComments] = useState<PinnedSequenceComment[]>(() =>
    loadComments(constructs),
  );
  const [scopeFilter, setScopeFilter] = useState<"active" | "all">("active");
  const [statusFilter, setStatusFilter] = useState<"open" | "resolved" | "all">("open");
  const [searchQuery, setSearchQuery] = useState("");

  // New comment composer state (1-based display inputs converted to 0-based on save)
  const activeConstruct = useMemo(
    () => constructs.find((c) => c.id === activeConstructId) ?? constructs[0] ?? null,
    [constructs, activeConstructId],
  );
  const [draftStartBp, setDraftStartBp] = useState<string>("1");
  const [draftEndBp, setDraftEndBp] = useState<string>("60");
  const [draftBody, setDraftBody] = useState<string>("");
  const [replyingToId, setReplyingToId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState<string>("");

  // Keep draft range synced with active canvas selection whenever modal opens or selection changes
  useEffect(() => {
    if (!isOpen) return;
    if (selection) {
      setDraftStartBp(String(selection.start + 1));
      setDraftEndBp(String(Math.max(selection.start + 1, selection.end)));
    } else if (activeConstruct) {
      const len = activeConstruct.sequence.length;
      setDraftStartBp("1");
      setDraftEndBp(String(Math.min(len, 60)));
    }
  }, [isOpen, selection, activeConstruct]);

  // Persist comments to localStorage under pstash.comments.v1
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(COMMENTS_STORAGE_KEY, JSON.stringify(comments));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, [comments]);

  // Persist collab connection preferences
  useEffect(() => {
    saveCollabPrefs(prefs);
  }, [prefs]);

  // Push presence updates when connected and selection / active construct changes
  useEffect(() => {
    const client = syncClientRef.current;
    if (!client || connectionState !== "connected" || !activeConstruct) return;
    client.updatePresence(
      activeConstruct.id,
      selection ? { positionBp: selection.start } : { positionBp: 0 },
      selection ? { start: selection.start, end: selection.end } : undefined,
    );
  }, [connectionState, activeConstruct, selection]);

  // Clean up WebSocket connection on unmount
  useEffect(() => {
    return () => {
      syncClientRef.current?.disconnect();
      syncClientRef.current = null;
    };
  }, []);

  const handleDisconnect = useCallback(() => {
    if (syncClientRef.current) {
      syncClientRef.current.disconnect();
      syncClientRef.current = null;
    }
    setConnectionState("disconnected");
    setLivePresence([]);
    setConnectionError(null);
  }, []);

  const handleConnect = useCallback(() => {
    const rawWsUrl = prefs.wsUrl.trim() || DEFAULT_SYNC_WS_URL;
    let normalizedWsUrl: string;
    try {
      const parsed = new URL(rawWsUrl);
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
        throw new Error("URL must start with ws:// or wss://");
      }
      normalizedWsUrl = parsed.toString();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid WebSocket URL";
      setConnectionError(msg);
      addToast({ kind: "error", title: "Invalid sync WebSocket URL", description: msg });
      return;
    }

    syncClientRef.current?.disconnect();
    setConnectionError(null);

    try {
      const docId = activeConstruct?.id ?? "workspace-room";
      const client = new PstashSyncClient({
        baseUrl: deriveHttpBaseUrl(normalizedWsUrl),
        wsUrl: normalizedWsUrl,
        token: prefs.token.trim() || "dev-local-token",
        orgId: "local-lab",
        workspaceId: prefs.workspaceId.trim() || "cloning-lab-main",
        clientId: clientIdRef.current,
        outboxStorage:
          typeof window !== "undefined"
            ? new BrowserLocalOutboxStorage(window.localStorage)
            : undefined,
        reconnect: {
          enabled: true,
          baseDelayMs: 1000,
          maxDelayMs: 8000,
          maxAttempts: 3,
        },
        onConnectionStateChange: (nextState) => {
          setConnectionState(nextState);
          if (nextState === "connected") {
            setConnectionError(null);
            addToast({
              kind: "success",
              title: "Connected to pStash Sync Room",
              description: `${prefs.workspaceId || "cloning-lab-main"} @ ${rawWsUrl}`,
            });
          } else if (nextState === "disconnected") {
            setLivePresence([]);
          }
        },
        onPresenceUpdated: (_roomDocId, entries) => {
          setLivePresence(entries);
        },
      });

      syncClientRef.current = client;
      client.connectWebSocket(docId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnectionError(msg);
      setConnectionState("disconnected");
      addToast({
        kind: "warning",
        title: "Sync server unreachable — staying in Local Preview mode",
        description: msg,
      });
    }
  }, [prefs, activeConstruct, addToast]);

  const roomMembers = useMemo<RoomMemberView[]>(() => {
    const selfName = prefs.displayName.trim() || "You";
    const selfEntry: RoomMemberView = {
      id: clientIdRef.current,
      displayName: selfName,
      handle: toHandle(selfName),
      roleLabel: connectionState === "connected" ? "Live · You" : "Local · You",
      color: hashColor(selfName),
      isSelf: true,
      isPreview: connectionState !== "connected",
      cursorBp: selection?.start ?? 0,
      selection: selection ? { start: selection.start, end: selection.end } : undefined,
      lastSeenAt: new Date().toISOString(),
    };

    if (connectionState === "connected") {
      const mapped = livePresence
        .filter((p) => p.clientId !== clientIdRef.current)
        .map<RoomMemberView>((p) => ({
          id: p.clientId,
          displayName: p.displayName || p.userId || p.clientId,
          handle: toHandle(p.displayName || p.userId || p.clientId),
          roleLabel: "Live Peer",
          color: hashColor(p.userId || p.clientId),
          cursorBp: p.cursor?.positionBp ?? p.selection?.start,
          selection: p.selection,
          lastSeenAt: p.lastSeenAt,
        }));
      return [selfEntry, ...mapped];
    }

    // Clean local preview peers when offline
    const seqLen = activeConstruct?.sequence.length ?? 2000;
    const f0 = activeConstruct?.features[0]?.segments?.[0];
    const f1 = activeConstruct?.features[1]?.segments?.[0];
    const previewPeers: RoomMemberView[] = [
      {
        id: "preview-maya",
        displayName: "Dr. Maya Lin",
        handle: "maya.lin",
        roleLabel: "Preview · PI Review",
        color: "#0EA5E9",
        isPreview: true,
        cursorBp: f0 ? f0.start : Math.min(120, Math.max(0, seqLen - 1)),
        selection: f0
          ? { start: f0.start, end: Math.min(seqLen, f0.end) }
          : { start: 0, end: Math.min(seqLen, 80) },
        lastSeenAt: new Date(Date.now() - 45_000).toISOString(),
      },
      {
        id: "preview-alex",
        displayName: "Alex Patel",
        handle: "alex.patel",
        roleLabel: "Preview · Cloning Bench",
        color: "#10B981",
        isPreview: true,
        cursorBp: f1 ? f1.start : Math.min(450, Math.max(0, seqLen - 1)),
        selection: f1
          ? { start: f1.start, end: Math.min(seqLen, f1.end) }
          : { start: Math.min(300, seqLen), end: Math.min(seqLen, 390) },
        lastSeenAt: new Date(Date.now() - 120_000).toISOString(),
      },
    ];
    return [selfEntry, ...previewPeers];
  }, [prefs.displayName, connectionState, livePresence, selection, activeConstruct]);

  const handleJumpToBp = useCallback(
    (constructId: string, start: number, end: number) => {
      const target = constructs.find((c) => c.id === constructId);
      if (!target) {
        addToast({
          kind: "warning",
          title: "Construct not in current vault",
          description: "The construct linked to this comment was deleted or renamed.",
        });
        return;
      }
      if (activeConstructId !== target.id) {
        selectConstruct(target.id);
      }
      const safeStart = Math.max(0, Math.min(target.sequence.length - 1, Math.floor(start)));
      const safeEnd = Math.max(
        safeStart + 1,
        Math.min(target.sequence.length, Math.floor(end)),
      );
      selectRange(safeStart, safeEnd, undefined, true);
      addToast({
        kind: "info",
        title: `Jumped to ${target.name}`,
        description: `${safeStart + 1}..${safeEnd} bp selected`,
      });
    },
    [constructs, activeConstructId, selectConstruct, selectRange, addToast],
  );

  const handleCreateComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConstruct) {
      addToast({ kind: "warning", title: "Open a construct first to pin a comment" });
      return;
    }
    const body = draftBody.trim();
    if (!body) return;

    const seqLen = Math.max(1, activeConstruct.sequence.length);
    const parsedStart1 = Number.parseInt(draftStartBp, 10);
    const parsedEnd1 = Number.parseInt(draftEndBp, 10);
    const start0 = Number.isFinite(parsedStart1)
      ? Math.max(0, Math.min(seqLen - 1, parsedStart1 - 1))
      : 0;
    const end0 = Number.isFinite(parsedEnd1)
      ? Math.max(start0 + 1, Math.min(seqLen, parsedEnd1))
      : Math.min(seqLen, start0 + 1);

    const nextComment: PinnedSequenceComment = {
      id: `cmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      constructId: activeConstruct.id,
      constructName: activeConstruct.name,
      start: start0,
      end: end0,
      author: prefs.displayName.trim() || "You",
      body,
      mentions: extractMentions(body),
      resolved: false,
      createdAt: new Date().toISOString(),
      replies: [],
    };

    setComments((prev) => [nextComment, ...prev]);
    setDraftBody("");

    // Best-effort push to sync client outbox if connected
    if (syncClientRef.current && connectionState === "connected") {
      void syncClientRef.current
        .enqueueEdit({
          docId: activeConstruct.id,
          docType: "construct_metadata",
          operations: [
            {
              type: "insert_block",
              blockId: nextComment.id,
              afterId: null,
              kind: "sequence_comment",
              fields: {
                start: nextComment.start,
                end: nextComment.end,
                author: nextComment.author,
                body: nextComment.body,
                mentions: nextComment.mentions,
                resolved: false,
              },
            },
          ],
          reasonForChange: `Pinned sequence comment at ${start0 + 1}..${end0} bp`,
        })
        .catch(() => {
          // Local persistence already succeeded
        });
    }

    addToast({
      kind: "success",
      title: "Pinned sequence comment",
      description: `${activeConstruct.name} · ${start0 + 1}..${end0} bp`,
    });
  };

  const handleToggleResolve = (commentId: string) => {
    setComments((prev) =>
      prev.map((c) => (c.id === commentId ? { ...c, resolved: !c.resolved } : c)),
    );
  };

  const handleDeleteComment = (commentId: string) => {
    setComments((prev) => prev.filter((c) => c.id !== commentId));
  };

  const handleAddReply = (commentId: string) => {
    const text = replyDraft.trim();
    if (!text) return;
    const reply: SequenceCommentReply = {
      id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      author: prefs.displayName.trim() || "You",
      body: text,
      mentions: extractMentions(text),
      createdAt: new Date().toISOString(),
    };
    setComments((prev) =>
      prev.map((c) =>
        c.id === commentId ? { ...c, replies: [...c.replies, reply] } : c,
      ),
    );
    setReplyDraft("");
    setReplyingToId(null);
  };

  const handleInsertMention = (handle: string) => {
    setDraftBody((prev) => {
      const spacer = prev.length > 0 && !prev.endsWith(" ") ? " " : "";
      return `${prev}${spacer}@${handle} `;
    });
  };

  const filteredComments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return comments.filter((c) => {
      if (scopeFilter === "active" && activeConstruct && c.constructId !== activeConstruct.id) {
        return false;
      }
      if (statusFilter === "open" && c.resolved) return false;
      if (statusFilter === "resolved" && !c.resolved) return false;
      if (q) {
        const haystack = [
          c.constructName,
          c.author,
          c.body,
          ...c.mentions,
          ...c.replies.map((r) => `${r.author} ${r.body}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [comments, scopeFilter, statusFilter, searchQuery, activeConstruct]);

  const openCount = useMemo(() => comments.filter((c) => !c.resolved).length, [comments]);
  const resolvedCount = comments.length - openCount;

  if (!isOpen) return null;

  const shellClass = isDark
    ? "bg-[#0D1017] text-slate-100 border border-white/[0.1] shadow-2xl"
    : "bg-white text-slate-900 border border-slate-200 shadow-2xl";
  const panelClass = isDark
    ? "bg-[#131722] border border-white/[0.08]"
    : "bg-slate-50 border border-slate-200";
  const inputClass = isDark
    ? "h-8 px-2.5 rounded-lg border border-white/[0.1] bg-[#0B0D12] text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-indigo-500"
    : "h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-indigo-500";
  const mutedText = isDark ? "text-slate-400" : "text-slate-500";

  const statusBadge = (() => {
    if (connectionState === "connected") {
      return {
        label: "Live Sync Connected",
        cls: isDark
          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
          : "bg-emerald-50 text-emerald-700 border-emerald-200",
        dot: "bg-emerald-400",
      };
    }
    if (connectionState === "connecting" || connectionState === "reconnecting") {
      return {
        label: connectionState === "connecting" ? "Connecting…" : "Reconnecting…",
        cls: isDark
          ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
          : "bg-amber-50 text-amber-700 border-amber-200",
        dot: "bg-amber-400 animate-pulse",
      };
    }
    return {
      label: "Local Preview Mode",
      cls: isDark
        ? "bg-slate-800 text-slate-300 border-white/[0.1]"
        : "bg-slate-100 text-slate-700 border-slate-200",
      dot: "bg-slate-400",
    };
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end bg-black/55 backdrop-blur-[2px] p-0 sm:p-4"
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
        className={`flex h-full sm:h-[90vh] w-full max-w-[960px] flex-col overflow-hidden sm:rounded-2xl ${shellClass}`}
      >
        {/* Header */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 ${
            isDark ? "border-white/[0.08] bg-[#10141F]" : "border-slate-200 bg-slate-50/90"
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
              <Users className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id={titleId} className="text-sm font-bold tracking-tight">
                  Multiplayer Room & Pinned Sequence Comments
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${statusBadge.dot}`} />
                  {statusBadge.label}
                </span>
              </div>
              <p className={`text-[11px] ${mutedText}`}>
                Real-time CRDT presence via @pstash/sync-client · Sequence review threads persisted locally
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Compact Avatar Stack */}
            <div className="flex items-center -space-x-1.5 mr-1">
              {roomMembers.slice(0, 5).map((member) => (
                <div
                  key={member.id}
                  title={`${member.displayName} (${member.roleLabel})`}
                  style={{ backgroundColor: member.color }}
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold text-white ring-2 ${
                    isDark ? "ring-[#10141F]" : "ring-white"
                  }`}
                >
                  {getInitials(member.displayName)}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close multiplayer presence panel"
              className={`rounded-lg p-1.5 transition-colors ${
                isDark
                  ? "text-slate-400 hover:bg-white/[0.08] hover:text-white"
                  : "text-slate-500 hover:bg-slate-200 hover:text-slate-900"
              }`}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body: Two-Column Drawer Layout */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left Column: Sync Connection & Live Room Members */}
          <div
            className={`flex flex-col gap-4 overflow-y-auto border-b lg:border-b-0 lg:border-r p-4 lg:col-span-5 ${
              isDark ? "border-white/[0.08]" : "border-slate-200"
            }`}
          >
            {/* Connection Card */}
            <div className={`rounded-xl p-3.5 space-y-3 ${panelClass}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  {connectionState === "connected" ? (
                    <PlugZap className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Plug className="h-3.5 w-3.5 text-indigo-400" />
                  )}
                  <span>Sync Server Connection</span>
                </div>
                {connectionState === "connected" ||
                connectionState === "connecting" ||
                connectionState === "reconnecting" ? (
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      isDark
                        ? "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                        : "bg-rose-50 text-rose-700 hover:bg-rose-100"
                    }`}
                  >
                    Disconnect
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleConnect}
                    className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 transition-colors"
                  >
                    Connect WS
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <div>
                  <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                    WebSocket URL (@pstash/sync-server)
                  </label>
                  <input
                    type="text"
                    value={prefs.wsUrl}
                    onChange={(e) => setPrefs((p) => ({ ...p, wsUrl: e.target.value }))}
                    placeholder={DEFAULT_SYNC_WS_URL}
                    className={`w-full font-mono ${inputClass}`}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                      Room / Workspace ID
                    </label>
                    <input
                      type="text"
                      value={prefs.workspaceId}
                      onChange={(e) =>
                        setPrefs((p) => ({ ...p, workspaceId: e.target.value }))
                      }
                      placeholder="cloning-lab-main"
                      className={`w-full ${inputClass}`}
                    />
                  </div>
                  <div>
                    <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                      Your Display Name
                    </label>
                    <input
                      type="text"
                      value={prefs.displayName}
                      onChange={(e) =>
                        setPrefs((p) => ({ ...p, displayName: e.target.value }))
                      }
                      placeholder="Dr. Ada Lovelace"
                      className={`w-full ${inputClass}`}
                    />
                  </div>
                </div>
                <div>
                  <label className={`block text-[10px] font-medium mb-1 ${mutedText}`}>
                    Room Token (optional)
                  </label>
                  <input
                    type="password"
                    value={prefs.token}
                    onChange={(e) => setPrefs((p) => ({ ...p, token: e.target.value }))}
                    placeholder="Bearer token"
                    className={`w-full font-mono ${inputClass}`}
                  />
                </div>
              </div>

              {connectionError && (
                <div
                  className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                    isDark
                      ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                      : "border-rose-200 bg-rose-50 text-rose-700"
                  }`}
                >
                  {connectionError}
                </div>
              )}

              {connectionState === "disconnected" && !connectionError && (
                <div
                  className={`flex items-start gap-2 rounded-lg px-2.5 py-2 text-[11px] ${
                    isDark
                      ? "bg-white/[0.03] text-slate-400"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  <WifiOff className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
                  <span>
                    Offline local preview mode is active. Comments still persist under{" "}
                    <code className="font-mono text-[10px]">pstash.comments.v1</code>.
                  </span>
                </div>
              )}
            </div>

            {/* Room Members List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 text-indigo-400" />
                  Room Members ({roomMembers.length})
                </span>
                {activeConstruct && (
                  <span className={`text-[10px] font-mono ${mutedText}`}>
                    Doc: {activeConstruct.name}
                  </span>
                )}
              </div>

              <div className="space-y-2">
                {roomMembers.map((member) => {
                  const hasSelection =
                    member.selection && member.selection.end > member.selection.start;
                  return (
                    <div
                      key={member.id}
                      className={`flex items-center justify-between gap-2.5 rounded-xl p-2.5 ${panelClass}`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="relative shrink-0">
                          <div
                            style={{ backgroundColor: member.color }}
                            className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-white shadow-sm"
                          >
                            {getInitials(member.displayName)}
                          </div>
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ${
                              isDark ? "ring-[#131722]" : "ring-slate-50"
                            } ${member.isPreview ? "bg-amber-400" : "bg-emerald-400"}`}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold">
                              {member.displayName}
                            </span>
                            <span className={`text-[10px] font-mono ${mutedText}`}>
                              @{member.handle}
                            </span>
                          </div>
                          <div className={`flex items-center gap-2 text-[10px] ${mutedText}`}>
                            <span>{member.roleLabel}</span>
                            {hasSelection && member.selection ? (
                              <span className="font-mono">
                                · {member.selection.start + 1}..{member.selection.end} bp
                              </span>
                            ) : typeof member.cursorBp === "number" ? (
                              <span className="font-mono">· bp {member.cursorBp + 1}</span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {!member.isSelf && activeConstruct && (hasSelection || typeof member.cursorBp === "number") && (
                        <button
                          type="button"
                          onClick={() => {
                            const start = member.selection?.start ?? member.cursorBp ?? 0;
                            const end =
                              member.selection?.end ??
                              Math.min(activeConstruct.sequence.length, start + 30);
                            handleJumpToBp(activeConstruct.id, start, end);
                          }}
                          className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                            isDark
                              ? "border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-indigo-500/20 hover:border-indigo-400/40"
                              : "border-slate-200 bg-white text-slate-700 hover:bg-indigo-50 hover:border-indigo-300"
                          }`}
                          title="Jump sequence view to this collaborator's cursor"
                        >
                          <Crosshair className="h-3 w-3" />
                          Follow
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Column: Pinned Sequence Review Comments */}
          <div className="flex min-h-0 flex-col overflow-hidden p-4 lg:col-span-7 gap-3">
            {/* Pin New Comment Composer */}
            <form
              onSubmit={handleCreateComment}
              className={`rounded-xl p-3.5 space-y-2.5 shrink-0 ${panelClass}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <MessageSquarePlus className="h-3.5 w-3.5 text-indigo-400" />
                  <span>
                    Pin Sequence Comment{" "}
                    {activeConstruct ? (
                      <span className={`font-mono font-normal ${mutedText}`}>
                        on {activeConstruct.name}
                      </span>
                    ) : null}
                  </span>
                </div>

                {selection && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftStartBp(String(selection.start + 1));
                      setDraftEndBp(String(Math.max(selection.start + 1, selection.end)));
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      isDark
                        ? "bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25"
                        : "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                    }`}
                  >
                    <Crosshair className="h-3 w-3" />
                    Use selection ({selection.start + 1}..{selection.end} bp)
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
                <div>
                  <label className={`block text-[10px] mb-1 ${mutedText}`}>Start (bp)</label>
                  <input
                    type="number"
                    min={1}
                    max={activeConstruct?.sequence.length ?? 999999}
                    value={draftStartBp}
                    onChange={(e) => setDraftStartBp(e.target.value)}
                    className={`w-full font-mono ${inputClass}`}
                  />
                </div>
                <div>
                  <label className={`block text-[10px] mb-1 ${mutedText}`}>End (bp)</label>
                  <input
                    type="number"
                    min={1}
                    max={activeConstruct?.sequence.length ?? 999999}
                    value={draftEndBp}
                    onChange={(e) => setDraftEndBp(e.target.value)}
                    className={`w-full font-mono ${inputClass}`}
                  />
                </div>
                <div className="col-span-2 flex flex-wrap items-center gap-1">
                  <span className={`text-[10px] mr-0.5 flex items-center gap-0.5 ${mutedText}`}>
                    <AtSign className="h-3 w-3" />
                    Mention:
                  </span>
                  {roomMembers
                    .filter((m) => !m.isSelf)
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleInsertMention(m.handle)}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors ${
                          isDark
                            ? "bg-white/[0.06] text-slate-300 hover:bg-indigo-500/25 hover:text-indigo-200"
                            : "bg-slate-200/80 text-slate-700 hover:bg-indigo-100 hover:text-indigo-700"
                        }`}
                      >
                        @{m.handle}
                      </button>
                    ))}
                </div>
              </div>

              <div className="flex gap-2">
                <textarea
                  rows={2}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder="Write a review comment tied to these bp coordinates… use @name to mention a teammate"
                  className={`flex-1 rounded-lg border p-2 text-xs outline-none resize-none focus:border-indigo-500 ${
                    isDark
                      ? "border-white/[0.1] bg-[#0B0D12] text-slate-100 placeholder:text-slate-500"
                      : "border-slate-300 bg-white text-slate-900 placeholder:text-slate-400"
                  }`}
                />
                <button
                  type="submit"
                  disabled={!draftBody.trim() || !activeConstruct}
                  className="self-end inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                >
                  <Send className="h-3.5 w-3.5" />
                  Pin
                </button>
              </div>
            </form>

            {/* Filter & Search Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "open", label: `Open (${openCount})` },
                    { id: "resolved", label: `Resolved (${resolvedCount})` },
                    { id: "all", label: `All (${comments.length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      statusFilter === tab.id
                        ? "bg-indigo-600 text-white"
                        : isDark
                          ? "bg-white/[0.05] text-slate-300 hover:bg-white/[0.1]"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setScopeFilter((prev) => (prev === "active" ? "all" : "active"))
                  }
                  className={`ml-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                    scopeFilter === "active"
                      ? isDark
                        ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                        : "border-indigo-300 bg-indigo-50 text-indigo-700"
                      : isDark
                        ? "border-white/[0.1] bg-transparent text-slate-400"
                        : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  {scopeFilter === "active" ? "Current Construct" : "All Constructs"}
                </button>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter comments or @mentions…"
                  className={`w-48 pl-7 ${inputClass}`}
                />
              </div>
            </div>

            {/* Comments Thread List */}
            <div className="min-h-0 flex-1 overflow-y-auto space-y-2.5 pr-1">
              {filteredComments.length === 0 ? (
                <div
                  className={`flex flex-col items-center justify-center rounded-xl border border-dashed py-10 text-center ${
                    isDark ? "border-white/[0.1] text-slate-500" : "border-slate-300 text-slate-400"
                  }`}
                >
                  <MessageSquare className="h-7 w-7 mb-2 opacity-50" />
                  <p className="text-xs font-medium">No sequence comments match this filter</p>
                  <p className="text-[11px] mt-0.5">
                    Select bases on the map or sequence view and pin a review comment above.
                  </p>
                </div>
              ) : (
                filteredComments.map((comment) => {
                  const isReplying = replyingToId === comment.id;
                  const authorColor = hashColor(comment.author);
                  return (
                    <div
                      key={comment.id}
                      className={`rounded-xl p-3.5 space-y-2.5 transition-opacity ${panelClass} ${
                        comment.resolved ? "opacity-70" : ""
                      }`}
                    >
                      {/* Comment Top Row */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            style={{ backgroundColor: authorColor }}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                          >
                            {getInitials(comment.author)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold">{comment.author}</span>
                              <span className={`text-[10px] ${mutedText}`}>
                                {formatRelativeTime(comment.createdAt)}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  isDark
                                    ? "bg-white/[0.06] text-slate-300"
                                    : "bg-slate-200/80 text-slate-700"
                                }`}
                              >
                                {comment.constructName} · {comment.start + 1}..{comment.end} bp
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              handleJumpToBp(comment.constructId, comment.start, comment.end)
                            }
                            className="inline-flex items-center gap-1 rounded-md bg-indigo-600/90 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500 transition-colors"
                            title="Select and scroll to this bp range"
                          >
                            <Crosshair className="h-3 w-3" />
                            Jump to bp
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleResolve(comment.id)}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                              comment.resolved
                                ? isDark
                                  ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                                  : "border-emerald-300 bg-emerald-50 text-emerald-700"
                                : isDark
                                  ? "border-white/[0.1] bg-white/[0.03] text-slate-300 hover:bg-white/[0.08]"
                                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                            }`}
                            title={comment.resolved ? "Reopen comment" : "Mark resolved"}
                          >
                            {comment.resolved ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <Circle className="h-3 w-3" />
                            )}
                            {comment.resolved ? "Resolved" : "Resolve"}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteComment(comment.id)}
                            aria-label="Delete comment"
                            className={`rounded-md p-1 transition-colors ${
                              isDark
                                ? "text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                                : "text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            }`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Comment Body */}
                      <p className="text-xs leading-relaxed whitespace-pre-wrap">
                        {renderCommentTextWithMentions(comment.body, isDark)}
                      </p>

                      {/* Replies */}
                      {comment.replies.length > 0 && (
                        <div
                          className={`space-y-2 border-l-2 pl-3 ${
                            isDark ? "border-indigo-500/30" : "border-indigo-200"
                          }`}
                        >
                          {comment.replies.map((reply) => (
                            <div key={reply.id} className="space-y-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-semibold">
                                  {reply.author}
                                </span>
                                <span className={`text-[10px] ${mutedText}`}>
                                  {formatRelativeTime(reply.createdAt)}
                                </span>
                              </div>
                              <p className="text-[11px] leading-relaxed whitespace-pre-wrap">
                                {renderCommentTextWithMentions(reply.body, isDark)}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Reply Trigger / Inline Reply Box */}
                      {isReplying ? (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="text"
                            value={replyDraft}
                            onChange={(e) => setReplyDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                handleAddReply(comment.id);
                              }
                            }}
                            placeholder="Write a reply… (supports @mentions)"
                            className={`flex-1 ${inputClass}`}
                          />
                          <button
                            type="button"
                            onClick={() => handleAddReply(comment.id)}
                            disabled={!replyDraft.trim()}
                            className="rounded-md bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
                          >
                            Reply
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(null);
                              setReplyDraft("");
                            }}
                            className={`rounded-md px-2 py-1.5 text-[11px] ${mutedText} hover:underline`}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(comment.id);
                              setReplyDraft("");
                            }}
                            className={`inline-flex items-center gap-1 text-[11px] font-medium ${mutedText} hover:text-indigo-400 transition-colors`}
                          >
                            <Reply className="h-3 w-3" />
                            Reply ({comment.replies.length})
                          </button>
                          {comment.mentions.length > 0 && (
                            <span className={`text-[10px] font-mono ${mutedText}`}>
                              Notified: {comment.mentions.map((m) => `@${m}`).join(", ")}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
