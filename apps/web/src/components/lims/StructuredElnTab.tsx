import React, { useMemo, useState } from "react";
import {
  AtSign,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  FilePlus2,
  FlaskConical,
  Lock,
  Plus,
  Table2,
  Trash2,
} from "lucide-react";
import {
  BUILTIN_PROTOCOL_TEMPLATES,
  type AssayType,
  type ElnAssayTableBlock,
  type ElnBlock,
  type ElnEntry,
  type ElnProtocolBlock,
  type ElnRegistrationTableBlock,
  type LimsDatabase,
} from "@pvault/lims-core";
import type { LimsPalette } from "./limsTheme";

export interface StructuredElnTabProps {
  db: LimsDatabase;
  palette: LimsPalette;
  onMutate: () => void;
  onSelectEntity?: (entityId: string) => void;
  onNotify?: (toast: {
    kind: "info" | "success" | "warning" | "error";
    title: string;
    description?: string;
  }) => void;
}

function makeBlockId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const StructuredElnTab: React.FC<StructuredElnTabProps> = ({
  db,
  palette: p,
  onMutate,
  onSelectEntity,
  onNotify,
}) => {
  const notebooks = db.listNotebooks();
  const [selectedNotebookId, setSelectedNotebookId] = useState<string>(
    notebooks[0]?.id ?? ""
  );
  const entries = db.listElnEntries(selectedNotebookId || undefined);
  const [selectedEntryId, setSelectedEntryId] = useState<string>(
    entries[0]?.id ?? ""
  );

  const [newNotebookTitle, setNewNotebookTitle] = useState("");
  const [showNewNb, setShowNewNb] = useState(false);
  const [newEntryTitle, setNewEntryTitle] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [showNewEntry, setShowNewEntry] = useState(false);
  const [mentionFilter, setMentionFilter] = useState("");
  const [activeMentionBlockId, setActiveMentionBlockId] = useState<string | null>(
    null
  );

  const activeEntry: ElnEntry | undefined = useMemo(() => {
    if (selectedEntryId) {
      const found = db.getElnEntry(selectedEntryId);
      if (found) return found;
    }
    return entries[0];
  }, [db, selectedEntryId, entries]);

  const entities = db.listEntities().filter((e) => e.status !== "archived");
  const schemas = db.listSchemas();
  const boxes = db.listBoxes();
  const isLocked = activeEntry?.status === "signed";

  const updateBlocks = (nextBlocks: ElnBlock[]) => {
    if (!activeEntry || isLocked) return;
    db.updateElnEntry(activeEntry.id, { blocks: nextBlocks });
    onMutate();
  };

  const handleCreateNotebook = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNotebookTitle.trim()) return;
    const nb = db.createNotebook({ title: newNotebookTitle.trim() });
    setSelectedNotebookId(nb.id);
    setNewNotebookTitle("");
    setShowNewNb(false);
    onMutate();
  };

  const handleCreateEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const nbId = selectedNotebookId || notebooks[0]?.id;
    if (!nbId || !newEntryTitle.trim()) return;
    const created = db.createElnEntry({
      notebookId: nbId,
      title: newEntryTitle.trim(),
      templateId: selectedTemplateId || undefined,
      blocks: selectedTemplateId
        ? undefined
        : [
            {
              id: makeBlockId("blk"),
              type: "paragraph",
              text: "Experiment notes... Type @PLM-0001 to mention a registry entity.",
            },
          ],
    });
    setSelectedEntryId(created.id);
    setNewEntryTitle("");
    setSelectedTemplateId("");
    setShowNewEntry(false);
    onMutate();
  };

  const addBlock = (kind: ElnBlock["type"]) => {
    if (!activeEntry || isLocked) return;
    let block: ElnBlock;
    if (kind === "heading") {
      block = { id: makeBlockId("blk"), type: "heading", level: 2, text: "Section Heading" };
    } else if (kind === "paragraph") {
      block = { id: makeBlockId("blk"), type: "paragraph", text: "" };
    } else if (kind === "registration_table") {
      block = {
        id: makeBlockId("blk"),
        type: "registration_table",
        title: "Bulk Construct Registration",
        schemaPrefix: "PLM",
        columns: ["resistance", "origin", "promoter"],
        targetBoxId: boxes[0]?.id,
        defaultVolumeUl: 50,
        defaultConcentrationNgUl: 200,
        rows: [
          {
            id: makeBlockId("row"),
            name: "",
            sequence: "",
            topology: "circular",
            moleculeType: "dsDNA",
            fields: { resistance: "Ampicillin", origin: "ColE1 / pUC", promoter: "" },
          },
        ],
      };
    } else if (kind === "assay_table") {
      block = {
        id: makeBlockId("blk"),
        type: "assay_table",
        title: "Assay Results Table",
        rows: [
          {
            id: makeBlockId("arow"),
            entityRef: entities[0]?.registryId ?? "",
            assayName: "Sanger QC",
            assayType: "sanger_qc",
            passed: true,
            metrics: { identity_pct: 100 },
          },
        ],
      };
    } else {
      block = {
        id: makeBlockId("blk"),
        type: "protocol",
        title: "Protocol Steps",
        steps: [{ id: makeBlockId("stp"), text: "Step 1", done: false }],
      };
    }
    updateBlocks([...activeEntry.blocks, block]);
  };

  const insertMentionIntoParagraph = (blockId: string, registryId: string) => {
    if (!activeEntry || isLocked) return;
    const next = activeEntry.blocks.map((b) => {
      if (b.id !== blockId || b.type !== "paragraph") return b;
      const suffix = b.text.endsWith(" ") || b.text === "" ? "" : " ";
      return { ...b, text: `${b.text}${suffix}@${registryId} ` };
    });
    updateBlocks(next);
    setActiveMentionBlockId(null);
    setMentionFilter("");
  };

  const renderParagraphMentions = (text: string) => {
    const parts = text.split(/(@[A-Z]{2,6}-\d{1,6}\b)/g);
    return parts.map((part, idx) => {
      if (/^@[A-Z]{2,6}-\d{1,6}$/.test(part)) {
        const regId = part.slice(1);
        const entity = db.getEntity(regId);
        if (entity) {
          return (
            <button
              key={`${part}_${idx}`}
              type="button"
              onClick={() => onSelectEntity?.(entity.id)}
              className="mx-0.5 inline-flex items-center gap-1 rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/30"
              title={`${entity.registryId}: ${entity.name}`}
            >
              <span>@{entity.registryId}</span>
              <span className="font-sans font-normal opacity-80">{entity.name}</span>
            </button>
          );
        }
      }
      return <span key={idx}>{part}</span>;
    });
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Left Sidebar: Notebooks & Entries */}
      <div className={`flex min-h-0 flex-col rounded-lg border p-3 lg:col-span-3 ${p.surface} ${p.border}`}>
        <div className="mb-2 flex items-center justify-between">
          <h3 className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${p.textMuted}`}>
            <BookOpen className="h-3.5 w-3.5" />
            Notebooks
          </h3>
          <button
            type="button"
            onClick={() => setShowNewNb((v) => !v)}
            className={`rounded px-1.5 py-0.5 text-[11px] ${p.buttonSecondary}`}
          >
            + Notebook
          </button>
        </div>

        {showNewNb && (
          <form onSubmit={handleCreateNotebook} className="mb-2 flex gap-1.5">
            <input
              type="text"
              value={newNotebookTitle}
              onChange={(e) => setNewNotebookTitle(e.target.value)}
              placeholder="Notebook title..."
              className={`flex-1 rounded px-2 py-1 text-xs ${p.input}`}
            />
            <button type="submit" className={`rounded px-2 py-1 text-xs ${p.buttonPrimary}`}>
              Add
            </button>
          </form>
        )}

        <select
          value={selectedNotebookId}
          onChange={(e) => setSelectedNotebookId(e.target.value)}
          className={`mb-3 w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
        >
          <option value="">All Notebooks</option>
          {notebooks.map((nb) => (
            <option key={nb.id} value={nb.id}>
              {nb.title}
            </option>
          ))}
        </select>

        <div className="mb-2 flex items-center justify-between">
          <span className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
            Entries ({entries.length})
          </span>
          <button
            type="button"
            onClick={() => setShowNewEntry((v) => !v)}
            className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${p.buttonPrimary}`}
          >
            <FilePlus2 className="h-3 w-3" />
            New Entry
          </button>
        </div>

        {showNewEntry && (
          <form
            onSubmit={handleCreateEntry}
            className={`mb-2 space-y-1.5 rounded-md border p-2 text-xs ${p.surfaceElevated} ${p.border}`}
          >
            <input
              type="text"
              required
              value={newEntryTitle}
              onChange={(e) => setNewEntryTitle(e.target.value)}
              placeholder="Experiment title..."
              className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
            />
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
            >
              <option value="">Blank Entry</option>
              {BUILTIN_PROTOCOL_TEMPLATES.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  Template: {tpl.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className={`w-full rounded py-1 text-xs font-medium ${p.buttonPrimary}`}
            >
              Create Entry
            </button>
          </form>
        )}

        <div className="min-h-0 flex-1 space-y-1.5 overflow-auto pr-1">
          {entries.map((entry) => {
            const active = activeEntry?.id === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => setSelectedEntryId(entry.id)}
                className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                  active ? p.pillActive : p.pillIdle
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-xs font-semibold">{entry.title}</span>
                  {entry.status === "signed" && (
                    <Lock className="h-3 w-3 shrink-0 text-emerald-400" />
                  )}
                </div>
                <div className={`mt-0.5 flex items-center justify-between text-[10px] ${p.textMuted}`}>
                  <span>{entry.entryDate}</span>
                  <span>{entry.mentionedEntityIds.length} mentions</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Workspace: Structured Block Editor */}
      <div className={`flex min-h-0 flex-col rounded-lg border p-4 lg:col-span-9 ${p.surface} ${p.border}`}>
        {activeEntry ? (
          <>
            {/* Entry Header */}
            <div className={`mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3 ${p.border}`}>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className={`text-base font-semibold ${p.textPrimary}`}>
                    {activeEntry.title}
                  </h2>
                  <span
                    className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      isLocked ? p.badgeSuccess : p.badgeNeutral
                    }`}
                  >
                    {activeEntry.status.replace(/_/g, " ")}
                  </span>
                </div>
                <div className={`mt-0.5 text-xs ${p.textMuted}`}>
                  {activeEntry.entryDate} • Author: {activeEntry.author}
                  {activeEntry.signedBy && ` • Signed by ${activeEntry.signedBy}`}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {!isLocked && (
                  <>
                    <button
                      type="button"
                      onClick={() => addBlock("paragraph")}
                      className={`rounded px-2 py-1 text-xs ${p.buttonSecondary}`}
                    >
                      + Paragraph
                    </button>
                    <button
                      type="button"
                      onClick={() => addBlock("registration_table")}
                      className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${p.buttonSecondary}`}
                    >
                      <Table2 className="h-3.5 w-3.5 text-indigo-400" />
                      + Registration Table
                    </button>
                    <button
                      type="button"
                      onClick={() => addBlock("assay_table")}
                      className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${p.buttonSecondary}`}
                    >
                      <FlaskConical className="h-3.5 w-3.5 text-cyan-400" />
                      + Assay Table
                    </button>
                    <button
                      type="button"
                      onClick={() => addBlock("protocol")}
                      className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${p.buttonSecondary}`}
                    >
                      <ClipboardCheck className="h-3.5 w-3.5 text-emerald-400" />
                      + Checklist
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        db.signElnEntry(activeEntry.id, "Lab User");
                        onMutate();
                        onNotify?.({
                          kind: "success",
                          title: "ELN Entry Signed & Locked",
                        });
                      }}
                      className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${p.buttonPrimary}`}
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Sign & Lock
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Blocks */}
            <div className="min-h-0 flex-1 space-y-3 overflow-auto pr-1">
              {activeEntry.blocks.map((block) => {
                if (block.type === "heading") {
                  return (
                    <div key={block.id} className="flex items-center gap-2">
                      <input
                        type="text"
                        disabled={isLocked}
                        value={block.text}
                        onChange={(e) =>
                          updateBlocks(
                            activeEntry.blocks.map((b) =>
                              b.id === block.id ? { ...b, text: e.target.value } : b
                            )
                          )
                        }
                        className={`flex-1 rounded px-2 py-1 text-sm font-semibold ${p.input}`}
                      />
                    </div>
                  );
                }

                if (block.type === "paragraph") {
                  const mentionMatches = entities.filter(
                    (e) =>
                      !mentionFilter ||
                      e.registryId.toLowerCase().includes(mentionFilter.toLowerCase()) ||
                      e.name.toLowerCase().includes(mentionFilter.toLowerCase())
                  );
                  return (
                    <div
                      key={block.id}
                      className={`rounded-md border p-3 ${p.surfaceElevated} ${p.borderSubtle}`}
                    >
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className={`text-[10px] font-semibold uppercase ${p.textMuted}`}>
                          Notes & @Mentions
                        </span>
                        {!isLocked && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setActiveMentionBlockId(
                                  activeMentionBlockId === block.id ? null : block.id
                                )
                              }
                              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] ${p.buttonSecondary}`}
                            >
                              <AtSign className="h-3 w-3 text-indigo-400" />
                              Insert @Entity
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateBlocks(
                                  activeEntry.blocks.filter((b) => b.id !== block.id)
                                )
                              }
                              className={`rounded p-1 ${p.buttonGhost}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>

                      {activeMentionBlockId === block.id && !isLocked && (
                        <div className={`mb-2 rounded border p-2 ${p.surface} ${p.border}`}>
                          <input
                            type="text"
                            value={mentionFilter}
                            onChange={(e) => setMentionFilter(e.target.value)}
                            placeholder="Filter entities (e.g. PLM-0001)..."
                            className={`mb-1.5 w-full rounded px-2 py-1 text-xs ${p.input}`}
                          />
                          <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
                            {mentionMatches.slice(0, 12).map((ent) => (
                              <button
                                key={ent.id}
                                type="button"
                                onClick={() =>
                                  insertMentionIntoParagraph(block.id, ent.registryId)
                                }
                                className={`rounded px-2 py-0.5 text-[11px] ${p.pillIdle}`}
                              >
                                <span className="font-mono font-semibold text-indigo-400">
                                  @{ent.registryId}
                                </span>{" "}
                                {ent.name}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {!isLocked && (
                        <textarea
                          rows={2}
                          value={block.text}
                          onChange={(e) =>
                            updateBlocks(
                              activeEntry.blocks.map((b) =>
                                b.id === block.id ? { ...b, text: e.target.value } : b
                              )
                            )
                          }
                          placeholder="Write observations and use @PLM-0001 to link entities..."
                          className={`w-full rounded px-2.5 py-1.5 text-xs ${p.input}`}
                        />
                      )}

                      {block.text && (
                        <div className={`mt-2 text-xs leading-relaxed ${p.textSecondary}`}>
                          {renderParagraphMentions(block.text)}
                        </div>
                      )}
                    </div>
                  );
                }

                if (block.type === "registration_table") {
                  const tbl = block as ElnRegistrationTableBlock;
                  const updateTbl = (nextTbl: ElnRegistrationTableBlock) =>
                    updateBlocks(
                      activeEntry.blocks.map((b) => (b.id === tbl.id ? nextTbl : b))
                    );

                  return (
                    <div
                      key={tbl.id}
                      className={`rounded-md border p-3 ${p.surfaceElevated} ${p.border}`}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Table2 className="h-4 w-4 text-indigo-400" />
                          <span className="text-xs font-semibold">{tbl.title}</span>
                          <select
                            disabled={isLocked}
                            value={tbl.schemaPrefix}
                            onChange={(e) =>
                              updateTbl({ ...tbl, schemaPrefix: e.target.value })
                            }
                            className={`rounded px-2 py-0.5 font-mono text-[11px] ${p.input}`}
                          >
                            {schemas.map((s) => (
                              <option key={s.id} value={s.prefix}>
                                {s.prefix} ({s.name})
                              </option>
                            ))}
                          </select>
                          <select
                            disabled={isLocked}
                            value={tbl.targetBoxId ?? ""}
                            onChange={(e) =>
                              updateTbl({
                                ...tbl,
                                targetBoxId: e.target.value || undefined,
                              })
                            }
                            className={`rounded px-2 py-0.5 text-[11px] ${p.input}`}
                          >
                            <option value="">No box auto-place</option>
                            {boxes.map((b) => (
                              <option key={b.id} value={b.id}>
                                Auto-place: {b.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        {!isLocked && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateTbl({
                                  ...tbl,
                                  rows: [
                                    ...tbl.rows,
                                    {
                                      id: makeBlockId("row"),
                                      name: "",
                                      sequence: "",
                                      topology: "circular",
                                      moleculeType: "dsDNA",
                                      fields: { resistance: "Ampicillin" },
                                    },
                                  ],
                                })
                              }
                              className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${p.buttonSecondary}`}
                            >
                              <Plus className="h-3 w-3" />
                              Add Row
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const res = db.bulkRegisterFromElnTable(
                                  activeEntry.id,
                                  tbl.id
                                );
                                onMutate();
                                onNotify?.({
                                  kind:
                                    res.errors.length > 0 && res.registered.length === 0
                                      ? "warning"
                                      : "success",
                                  title: `Bulk registered ${res.registered.length} entity(ies)`,
                                  description:
                                    res.errors.length > 0
                                      ? `${res.errors.length} row(s) flagged (check table)`
                                      : res.containers.length > 0
                                        ? `Placed ${res.containers.length} tube(s) in box`
                                        : undefined,
                                });
                              }}
                              className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Bulk Register
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="overflow-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className={`border-b ${p.tableHeader}`}>
                              <th className="px-2 py-1.5">Entity Name</th>
                              <th className="px-2 py-1.5">Sequence (optional)</th>
                              <th className="px-2 py-1.5">Resistance / Key</th>
                              <th className="px-2 py-1.5">Registered ID</th>
                            </tr>
                          </thead>
                          <tbody className={`divide-y ${p.divider}`}>
                            {tbl.rows.map((row) => (
                              <tr key={row.id}>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    disabled={isLocked || Boolean(row.registeredEntityId)}
                                    value={row.name}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? { ...r, name: e.target.value }
                                            : r
                                        ),
                                      })
                                    }
                                    placeholder="Construct name"
                                    className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    disabled={isLocked || Boolean(row.registeredEntityId)}
                                    value={row.sequence ?? ""}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? { ...r, sequence: e.target.value }
                                            : r
                                        ),
                                      })
                                    }
                                    placeholder="ATGC..."
                                    className={`w-full rounded px-2 py-1 font-mono text-[11px] ${p.input}`}
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    disabled={isLocked || Boolean(row.registeredEntityId)}
                                    value={String(row.fields?.resistance ?? "")}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? {
                                                ...r,
                                                fields: {
                                                  ...r.fields,
                                                  resistance: e.target.value,
                                                },
                                              }
                                            : r
                                        ),
                                      })
                                    }
                                    placeholder="Ampicillin"
                                    className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  {row.registeredRegistryId ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        row.registeredEntityId &&
                                        onSelectEntity?.(row.registeredEntityId)
                                      }
                                      className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300"
                                    >
                                      {row.registeredRegistryId}
                                    </button>
                                  ) : row.error ? (
                                    <span className="text-[11px] text-rose-400" title={row.error}>
                                      {row.error.slice(0, 48)}
                                    </span>
                                  ) : (
                                    <span className={`text-[11px] ${p.textMuted}`}>Pending</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                }

                if (block.type === "assay_table") {
                  const tbl = block as ElnAssayTableBlock;
                  const updateTbl = (nextTbl: ElnAssayTableBlock) =>
                    updateBlocks(
                      activeEntry.blocks.map((b) => (b.id === tbl.id ? nextTbl : b))
                    );

                  return (
                    <div
                      key={tbl.id}
                      className={`rounded-md border p-3 ${p.surfaceElevated} ${p.border}`}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FlaskConical className="h-4 w-4 text-cyan-400" />
                          <span className="text-xs font-semibold">{tbl.title}</span>
                        </div>
                        {!isLocked && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateTbl({
                                  ...tbl,
                                  rows: [
                                    ...tbl.rows,
                                    {
                                      id: makeBlockId("arow"),
                                      entityRef: entities[0]?.registryId ?? "",
                                      assayName: "Nanodrop",
                                      assayType: "nanodrop",
                                      passed: true,
                                      metrics: { conc_ng_ul: 200 },
                                    },
                                  ],
                                })
                              }
                              className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] ${p.buttonSecondary}`}
                            >
                              <Plus className="h-3 w-3" />
                              Add Row
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const res = db.syncAssayTableFromEln(
                                  activeEntry.id,
                                  tbl.id
                                );
                                onMutate();
                                onNotify?.({
                                  kind: "success",
                                  title: `Synced ${res.recorded.length} assay result(s)`,
                                });
                              }}
                              className={`rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
                            >
                              Sync to Registry
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="overflow-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className={`border-b ${p.tableHeader}`}>
                              <th className="px-2 py-1.5">Entity</th>
                              <th className="px-2 py-1.5">Assay</th>
                              <th className="px-2 py-1.5">Type</th>
                              <th className="px-2 py-1.5">Result</th>
                              <th className="px-2 py-1.5">Status</th>
                            </tr>
                          </thead>
                          <tbody className={`divide-y ${p.divider}`}>
                            {tbl.rows.map((row) => (
                              <tr key={row.id}>
                                <td className="px-2 py-1.5">
                                  <select
                                    disabled={isLocked || Boolean(row.recordedResultId)}
                                    value={row.entityRef}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? { ...r, entityRef: e.target.value }
                                            : r
                                        ),
                                      })
                                    }
                                    className={`w-full rounded px-2 py-1 font-mono text-[11px] ${p.input}`}
                                  >
                                    {entities.map((ent) => (
                                      <option key={ent.id} value={ent.registryId}>
                                        {ent.registryId} ({ent.name})
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="px-2 py-1.5">
                                  <input
                                    type="text"
                                    disabled={isLocked || Boolean(row.recordedResultId)}
                                    value={row.assayName}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? { ...r, assayName: e.target.value }
                                            : r
                                        ),
                                      })
                                    }
                                    className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                                  />
                                </td>
                                <td className="px-2 py-1.5">
                                  <select
                                    disabled={isLocked || Boolean(row.recordedResultId)}
                                    value={row.assayType}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? {
                                                ...r,
                                                assayType: e.target.value as AssayType,
                                              }
                                            : r
                                        ),
                                      })
                                    }
                                    className={`rounded px-2 py-1 text-xs ${p.input}`}
                                  >
                                    <option value="sanger_qc">sanger_qc</option>
                                    <option value="nanodrop">nanodrop</option>
                                    <option value="qpcr">qpcr</option>
                                    <option value="elisa">elisa</option>
                                    <option value="flow">flow</option>
                                  </select>
                                </td>
                                <td className="px-2 py-1.5">
                                  <select
                                    disabled={isLocked || Boolean(row.recordedResultId)}
                                    value={row.passed === true ? "pass" : row.passed === false ? "fail" : "na"}
                                    onChange={(e) =>
                                      updateTbl({
                                        ...tbl,
                                        rows: tbl.rows.map((r) =>
                                          r.id === row.id
                                            ? {
                                                ...r,
                                                passed:
                                                  e.target.value === "pass"
                                                    ? true
                                                    : e.target.value === "fail"
                                                      ? false
                                                      : null,
                                              }
                                            : r
                                        ),
                                      })
                                    }
                                    className={`rounded px-2 py-1 text-xs ${p.input}`}
                                  >
                                    <option value="pass">PASS</option>
                                    <option value="fail">FAIL</option>
                                    <option value="na">N/A</option>
                                  </select>
                                </td>
                                <td className="px-2 py-1.5">
                                  {row.recordedResultId ? (
                                    <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                      Linked
                                    </span>
                                  ) : (
                                    <span className={`text-[11px] ${p.textMuted}`}>Unsynced</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                }

                // Protocol Checklist block
                const prot = block as ElnProtocolBlock;
                return (
                  <div
                    key={prot.id}
                    className={`rounded-md border p-3 ${p.surfaceElevated} ${p.borderSubtle}`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <ClipboardCheck className="h-4 w-4 text-emerald-400" />
                        {prot.title}
                      </span>
                      {!isLocked && (
                        <button
                          type="button"
                          onClick={() =>
                            updateBlocks(
                              activeEntry.blocks.map((b) =>
                                b.id === prot.id
                                  ? {
                                      ...prot,
                                      steps: [
                                        ...prot.steps,
                                        {
                                          id: makeBlockId("stp"),
                                          text: "New protocol step",
                                          done: false,
                                        },
                                      ],
                                    }
                                  : b
                              )
                            )
                          }
                          className={`rounded px-2 py-0.5 text-[11px] ${p.buttonSecondary}`}
                        >
                          + Step
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {prot.steps.map((step) => (
                        <label
                          key={step.id}
                          className="flex items-center gap-2 text-xs"
                        >
                          <input
                            type="checkbox"
                            disabled={isLocked}
                            checked={step.done}
                            onChange={(e) =>
                              updateBlocks(
                                activeEntry.blocks.map((b) =>
                                  b.id === prot.id
                                    ? {
                                        ...prot,
                                        steps: prot.steps.map((s) =>
                                          s.id === step.id
                                            ? { ...s, done: e.target.checked }
                                            : s
                                        ),
                                      }
                                    : b
                                )
                              )
                            }
                          />
                          <input
                            type="text"
                            disabled={isLocked}
                            value={step.text}
                            onChange={(e) =>
                              updateBlocks(
                                activeEntry.blocks.map((b) =>
                                  b.id === prot.id
                                    ? {
                                        ...prot,
                                        steps: prot.steps.map((s) =>
                                          s.id === step.id
                                            ? { ...s, text: e.target.value }
                                            : s
                                        ),
                                      }
                                    : b
                                )
                              )
                            }
                            className={`flex-1 rounded px-2 py-1 text-xs ${p.input} ${
                              step.done ? "line-through opacity-60" : ""
                            }`}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className={`flex h-full items-center justify-center text-xs ${p.textMuted}`}>
            Select or create an ELN entry to begin documenting experiments.
          </div>
        )}
      </div>
    </div>
  );
};
