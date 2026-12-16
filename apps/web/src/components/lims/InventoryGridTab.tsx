import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRightLeft,
  Bot,
  Check,
  Copy,
  Download,
  FolderTree,
  Grid3X3,
  LogIn,
  LogOut,
  Plus,
  Printer,
  Snowflake,
  TestTube2,
} from "lucide-react";
import {
  exportEchoWorklistCsv,
  exportHamiltonWorklistCsv,
  exportInventoryCsv,
  exportOpentronsPython,
  generateZplLabels,
  type BoxOrPlateFormat,
  type Container,
  type LimsDatabase,
  type LiquidTransferTask,
  type LocationKind,
} from "@pvault/lims-core";
import { downloadTextFile, type LimsPalette } from "./limsTheme";

export interface InventoryGridTabProps {
  db: LimsDatabase;
  palette: LimsPalette;
  selectedBoxId?: string | null;
  onSelectBox: (boxId: string) => void;
  onMutate: () => void;
  onSelectEntity?: (entityId: string) => void;
  onNotify?: (toast: {
    kind: "info" | "success" | "warning" | "error";
    title: string;
    description?: string;
  }) => void;
}

type GridColorBy = "entity" | "resistance" | "volume";

const RESISTANCE_COLORS: Record<string, string> = {
  Ampicillin: "#10B981",
  Kanamycin: "#F59E0B",
  Chloramphenicol: "#06B6D4",
  Spectinomycin: "#8B5CF6",
  Gentamicin: "#EC4899",
  Zeocin: "#3B82F6",
};

export const InventoryGridTab: React.FC<InventoryGridTabProps> = ({
  db,
  palette: p,
  selectedBoxId,
  onSelectBox,
  onMutate,
  onSelectEntity,
  onNotify,
}) => {
  const locations = db.listLocations();
  const boxes = db.listBoxes();
  const entities = db.listEntities().filter((e) => e.status !== "archived");
  const lowStockAlerts = db.getLowStockAlerts();

  const activeBox = useMemo(() => {
    if (selectedBoxId) {
      const found = boxes.find((b) => b.id === selectedBoxId);
      if (found) return found;
    }
    return boxes[0];
  }, [boxes, selectedBoxId]);

  const [selectedWell, setSelectedWell] = useState<string>("A1");
  const [colorBy, setColorBy] = useState<GridColorBy>("entity");

  // Place Container form
  const [placeEntityId, setPlaceEntityId] = useState<string>(entities[0]?.id ?? "");
  const [placeVolumeUl, setPlaceVolumeUl] = useState<number>(50);
  const [placeConcNgUl, setPlaceConcNgUl] = useState<number>(200);
  const [placeLot, setPlaceLot] = useState<string>("");

  // Transfer / Aliquot form
  const [transferVolumeUl, setTransferVolumeUl] = useState<number>(10);
  const [transferTargetBoxId, setTransferTargetBoxId] = useState<string>(
    boxes[1]?.id ?? boxes[0]?.id ?? ""
  );
  const [transferTargetWell, setTransferTargetWell] = useState<string>("A2");
  const [incrementFt, setIncrementFt] = useState<boolean>(true);

  // Add Location / Add Box modals inline
  const [showAddLocation, setShowAddLocation] = useState(false);
  const [newLocName, setNewLocName] = useState("");
  const [newLocKind, setNewLocKind] = useState<LocationKind>("freezer");
  const [newLocParentId, setNewLocParentId] = useState<string>(locations[0]?.id ?? "");
  const [newLocTemp, setNewLocTemp] = useState<string>("-80");

  const [showAddBox, setShowAddBox] = useState(false);
  const [newBoxName, setNewBoxName] = useState("");
  const [newBoxFormat, setNewBoxFormat] = useState<BoxOrPlateFormat>("9x9");
  const [newBoxLocationId, setNewBoxLocationId] = useState<string>(
    locations[locations.length - 1]?.id ?? ""
  );

  // Liquid-handler worklist queue & preview
  const [worklistQueue, setWorklistQueue] = useState<LiquidTransferTask[]>([]);
  const [exportPreview, setExportPreview] = useState<{
    title: string;
    filename: string;
    mime: string;
    content: string;
  } | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

  const grid = useMemo(() => {
    return activeBox ? db.getBoxGrid(activeBox.id) : null;
  }, [db, activeBox, boxes.length, db.listContainers().length]);

  const selectedContainer: Container | null = useMemo(() => {
    if (!grid) return null;
    for (const row of grid.slots) {
      for (const slot of row) {
        if (slot.well === selectedWell) return slot.container;
      }
    }
    return null;
  }, [grid, selectedWell]);

  const selectedContainerEntity = selectedContainer?.entityId
    ? db.getEntity(selectedContainer.entityId)
    : undefined;

  const resolveContainerCtx = (c: Container) => {
    const box = db.getBox(c.boxId);
    const entity = c.entityId ? db.getEntity(c.entityId) : undefined;
    return {
      box,
      entity,
      locationPath: box ? db.getLocationPath(box.locationId) : undefined,
    };
  };

  const getSlotAccentColor = (container: Container | null): string | null => {
    if (!container) return null;
    const entity = container.entityId ? db.getEntity(container.entityId) : undefined;
    if (colorBy === "volume") {
      if (container.volumeUl <= 0) return "#64748B";
      if (container.volumeUl <= container.lowStockThresholdUl) return "#F43F5E";
      if (container.volumeUl <= container.lowStockThresholdUl * 2) return "#F59E0B";
      return "#10B981";
    }
    if (colorBy === "resistance") {
      const res = String(entity?.fields?.resistance ?? "");
      return RESISTANCE_COLORS[res] ?? "#6366F1";
    }
    const schema = entity ? db.getSchema(entity.schemaId) : undefined;
    return schema?.color ?? "#6366F1";
  };

  const handlePlaceContainer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBox) return;
    try {
      const created = db.placeContainer({
        boxId: activeBox.id,
        well: selectedWell,
        entityId: placeEntityId || null,
        volumeUl: placeVolumeUl,
        concentrationNgUl: placeConcNgUl,
        lotNumber: placeLot.trim() || undefined,
      });
      onMutate();
      onNotify?.({
        kind: "success",
        title: `Placed ${created.barcode} at ${activeBox.name} ${created.well}`,
      });
    } catch (err) {
      onNotify?.({
        kind: "error",
        title: "Placement failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTransfer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedContainer) return;
    const targetBoxId = transferTargetBoxId || activeBox?.id;
    if (!targetBoxId) return;
    try {
      const res = db.transferVolume({
        sourceContainerId: selectedContainer.id,
        volumeUl: transferVolumeUl,
        targetBoxId,
        targetWell: transferTargetWell,
        incrementFreezeThaw: incrementFt,
      });
      onMutate();
      onNotify?.({
        kind: "success",
        title: `Transferred ${transferVolumeUl} uL`,
        description: `${res.source.well} → ${res.destination?.well ?? "aliquot"}`,
      });
    } catch (err) {
      onNotify?.({
        kind: "error",
        title: "Transfer failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleQueueWell = (container: Container) => {
    const box = db.getBox(container.boxId);
    const entity = container.entityId ? db.getEntity(container.entityId) : undefined;
    const nextIdx = worklistQueue.length;
    const destRow = String.fromCharCode(65 + Math.floor(nextIdx / 12));
    const destCol = (nextIdx % 12) + 1;
    const task: LiquidTransferTask = {
      sourcePlateName: box?.name ?? "Source_Plate",
      sourceBarcode: box?.barcode ?? container.barcode,
      sourceWell: container.well,
      destinationPlateName: "Normalization_Dest_96",
      destinationBarcode: "DST-96-01",
      destinationWell: `${destRow}${destCol}`,
      volumeUl: Math.min(5, Math.max(0.5, container.volumeUl)),
      registryId: entity?.registryId,
      sampleName: entity?.name ?? container.barcode,
    };
    setWorklistQueue((prev) => [...prev, task]);
    onNotify?.({
      kind: "info",
      title: `Queued ${entity?.registryId ?? container.barcode} (${container.well})`,
      description: `Assigned to destination well ${task.destinationWell}`,
    });
  };

  const getEffectiveTasks = (): LiquidTransferTask[] => {
    if (worklistQueue.length > 0) return worklistQueue;
    // Fallback: build tasks from all non-empty containers in the active box
    if (!activeBox) return [];
    return db
      .listContainers({ boxId: activeBox.id })
      .filter((c) => c.volumeUl > 0)
      .map((c, idx) => {
        const entity = c.entityId ? db.getEntity(c.entityId) : undefined;
        const destRow = String.fromCharCode(65 + Math.floor(idx / 12));
        const destCol = (idx % 12) + 1;
        return {
          sourcePlateName: activeBox.name,
          sourceBarcode: activeBox.barcode ?? c.barcode,
          sourceWell: c.well,
          destinationPlateName: "Dest_Plate_96",
          destinationBarcode: "DST-96-01",
          destinationWell: `${destRow}${destCol}`,
          volumeUl: Math.min(5, c.volumeUl),
          registryId: entity?.registryId,
          sampleName: entity?.name ?? c.barcode,
        };
      });
  };

  const openExport = (
    kind: "zpl_well" | "zpl_box" | "csv" | "echo" | "opentrons_ot2" | "opentrons_flex" | "hamilton"
  ) => {
    const tasks = getEffectiveTasks();
    if (kind === "zpl_well" && selectedContainer) {
      const content = generateZplLabels([selectedContainer], resolveContainerCtx);
      setExportPreview({
        title: `ZPL Label — ${selectedContainer.barcode}`,
        filename: `${selectedContainer.barcode}.zpl`,
        mime: "text/plain",
        content,
      });
      return;
    }
    if (kind === "zpl_box" && activeBox) {
      const boxContainers = db.listContainers({ boxId: activeBox.id });
      const content = generateZplLabels(boxContainers, resolveContainerCtx);
      setExportPreview({
        title: `ZPL Labels — ${activeBox.name} (${boxContainers.length} tubes)`,
        filename: `${activeBox.name.replace(/\s+/g, "_")}.zpl`,
        mime: "text/plain",
        content,
      });
      return;
    }
    if (kind === "csv" && activeBox) {
      const boxContainers = db.listContainers({ boxId: activeBox.id });
      setExportPreview({
        title: `Inventory CSV — ${activeBox.name}`,
        filename: `${activeBox.name.replace(/\s+/g, "_")}_inventory.csv`,
        mime: "text/csv",
        content: exportInventoryCsv(boxContainers, resolveContainerCtx),
      });
      return;
    }
    if (kind === "echo") {
      setExportPreview({
        title: `Echo Acoustic Worklist CSV (${tasks.length} transfers)`,
        filename: "echo_worklist.csv",
        mime: "text/csv",
        content: exportEchoWorklistCsv(tasks),
      });
      return;
    }
    if (kind === "opentrons_ot2") {
      setExportPreview({
        title: `Opentrons OT-2 Python Protocol (${tasks.length} transfers)`,
        filename: "pvault_ot2_protocol.py",
        mime: "text/x-python",
        content: exportOpentronsPython(tasks, { robotType: "OT-2" }),
      });
      return;
    }
    if (kind === "opentrons_flex") {
      setExportPreview({
        title: `Opentrons Flex Python Protocol (${tasks.length} transfers)`,
        filename: "pvault_flex_protocol.py",
        mime: "text/x-python",
        content: exportOpentronsPython(tasks, { robotType: "Flex" }),
      });
      return;
    }
    if (kind === "hamilton") {
      setExportPreview({
        title: `Hamilton / Tecan Worklist CSV (${tasks.length} transfers)`,
        filename: "hamilton_worklist.csv",
        mime: "text/csv",
        content: exportHamiltonWorklistCsv(tasks),
      });
    }
  };

  // Recursive location tree rendering
  const renderLocationBranch = (parentId: string | null, depth = 0): React.ReactNode => {
    const childLocs = locations.filter((l) => l.parentId === parentId);
    return childLocs.map((loc) => {
      const locBoxes = boxes.filter((b) => b.locationId === loc.id);
      return (
        <div key={loc.id} style={{ paddingLeft: depth > 0 ? 12 : 0 }} className="space-y-1">
          <div className={`flex items-center justify-between rounded px-2 py-1 text-xs ${p.textSecondary}`}>
            <div className="flex items-center gap-1.5 font-medium">
              <Snowflake className="h-3.5 w-3.5 text-cyan-400" />
              <span>{loc.name}</span>
            </div>
            {loc.temperatureC !== undefined && (
              <span className={`font-mono text-[10px] ${p.textMuted}`}>
                {loc.temperatureC}°C
              </span>
            )}
          </div>
          {locBoxes.map((b) => {
            const count = db.listContainers({ boxId: b.id }).length;
            const active = activeBox?.id === b.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => {
                  onSelectBox(b.id);
                  setSelectedWell("A1");
                }}
                style={{ marginLeft: 14 }}
                className={`flex w-[calc(100%-14px)] items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                  active ? p.pillActive : p.pillIdle
                }`}
              >
                <span className="truncate font-medium">{b.name}</span>
                <span className="ml-2 shrink-0 font-mono text-[10px] opacity-80">
                  {b.format} ({count}/{b.rows * b.cols})
                </span>
              </button>
            );
          })}
          {renderLocationBranch(loc.id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Low Stock Banner */}
      {lowStockAlerts.length > 0 && (
        <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${p.badgeWarning}`}>
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>
              <strong>{lowStockAlerts.length} low-stock container(s):</strong>{" "}
              {lowStockAlerts
                .slice(0, 3)
                .map(
                  (a) =>
                    `${a.entity?.registryId ?? a.container.barcode} (${a.box.name} ${a.container.well}: ${a.volumeUl} uL)`
                )
                .join(" • ")}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              const first = lowStockAlerts[0];
              onSelectBox(first.box.id);
              setSelectedWell(first.container.well);
            }}
            className="rounded border border-current px-2 py-0.5 text-[11px] font-medium hover:opacity-80"
          >
            Jump to {lowStockAlerts[0].container.well}
          </button>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left: Freezer & Location Tree */}
        <div className={`flex min-h-0 flex-col rounded-lg border p-3 lg:col-span-3 ${p.surface} ${p.border}`}>
          <div className="mb-2 flex items-center justify-between">
            <h3 className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${p.textMuted}`}>
              <FolderTree className="h-3.5 w-3.5" />
              Storage Tree
            </h3>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowAddLocation((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[11px] ${p.buttonSecondary}`}
                title="Add Room / Freezer / Rack"
              >
                + Loc
              </button>
              <button
                type="button"
                onClick={() => setShowAddBox((v) => !v)}
                className={`rounded px-1.5 py-0.5 text-[11px] ${p.buttonSecondary}`}
                title="Add Box or 96/384-Well Plate"
              >
                + Box
              </button>
            </div>
          </div>

          {showAddLocation && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newLocName.trim()) return;
                db.createLocation({
                  parentId: newLocParentId || null,
                  name: newLocName.trim(),
                  kind: newLocKind,
                  temperatureC: newLocTemp ? Number(newLocTemp) : undefined,
                });
                setNewLocName("");
                setShowAddLocation(false);
                onMutate();
              }}
              className={`mb-2 space-y-1.5 rounded-md border p-2 text-xs ${p.surfaceElevated} ${p.border}`}
            >
              <input
                type="text"
                required
                value={newLocName}
                onChange={(e) => setNewLocName(e.target.value)}
                placeholder="Location name (e.g. Rack B)"
                className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={newLocKind}
                  onChange={(e) => setNewLocKind(e.target.value as LocationKind)}
                  className={`rounded px-2 py-1 text-xs ${p.input}`}
                >
                  <option value="room">Room</option>
                  <option value="freezer">Freezer</option>
                  <option value="rack">Rack</option>
                  <option value="shelf">Shelf</option>
                </select>
                <input
                  type="number"
                  value={newLocTemp}
                  onChange={(e) => setNewLocTemp(e.target.value)}
                  placeholder="°C"
                  className={`rounded px-2 py-1 text-xs ${p.input}`}
                />
              </div>
              <select
                value={newLocParentId}
                onChange={(e) => setNewLocParentId(e.target.value)}
                className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
              >
                <option value="">Top-level (Root)</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    Inside: {l.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className={`w-full rounded py-1 text-xs font-medium ${p.buttonPrimary}`}
              >
                Create Location
              </button>
            </form>
          )}

          {showAddBox && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newBoxName.trim() || !newBoxLocationId) return;
                const created = db.createBoxOrPlate({
                  locationId: newBoxLocationId,
                  name: newBoxName.trim(),
                  format: newBoxFormat,
                });
                setNewBoxName("");
                setShowAddBox(false);
                onMutate();
                onSelectBox(created.id);
              }}
              className={`mb-2 space-y-1.5 rounded-md border p-2 text-xs ${p.surfaceElevated} ${p.border}`}
            >
              <input
                type="text"
                required
                value={newBoxName}
                onChange={(e) => setNewBoxName(e.target.value)}
                placeholder="Box or Plate name"
                className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
              />
              <select
                value={newBoxFormat}
                onChange={(e) => setNewBoxFormat(e.target.value as BoxOrPlateFormat)}
                className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
              >
                <option value="9x9">9×9 Cryo Box (81)</option>
                <option value="10x10">10×10 Cryo Box (100)</option>
                <option value="96-well">96-Well Plate</option>
                <option value="384-well">384-Well Plate</option>
              </select>
              <select
                value={newBoxLocationId}
                onChange={(e) => setNewBoxLocationId(e.target.value)}
                className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
              >
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className={`w-full rounded py-1 text-xs font-medium ${p.buttonPrimary}`}
              >
                Create Box / Plate
              </button>
            </form>
          )}

          <div className="min-h-0 flex-1 space-y-1.5 overflow-auto pr-1">
            {renderLocationBranch(null)}
          </div>
        </div>

        {/* Center: Interactive Box / Plate Grid + Automation Toolbar */}
        <div className={`flex min-h-0 flex-col rounded-lg border p-3 lg:col-span-5 ${p.surface} ${p.border}`}>
          {grid && activeBox ? (
            <>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Grid3X3 className="h-4 w-4 text-indigo-400" />
                    <h3 className={`text-sm font-semibold ${p.textPrimary}`}>
                      {activeBox.name}
                    </h3>
                    <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${p.badgeNeutral}`}>
                      {activeBox.format}
                    </span>
                  </div>
                  <div className={`text-[11px] ${p.textMuted}`}>
                    {db.getLocationPath(activeBox.locationId)} • {activeBox.barcode}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <span className={p.textMuted}>Color:</span>
                  {(["entity", "resistance", "volume"] as GridColorBy[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setColorBy(mode)}
                      className={`rounded px-2 py-0.5 text-[11px] capitalize ${
                        colorBy === mode ? p.pillActive : p.pillIdle
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              {/* Well Matrix */}
              <div className="min-h-0 flex-1 overflow-auto">
                <div
                  className="grid gap-1"
                  style={{
                    gridTemplateColumns: `repeat(${activeBox.cols}, minmax(${
                      activeBox.cols > 12 ? "28px" : "42px"
                    }, 1fr))`,
                  }}
                >
                  {grid.slots.flat().map((slot) => {
                    const isSelected = slot.well === selectedWell;
                    const accent = getSlotAccentColor(slot.container);
                    const entity = slot.container?.entityId
                      ? db.getEntity(slot.container.entityId)
                      : undefined;
                    return (
                      <button
                        key={slot.well}
                        type="button"
                        onClick={() => setSelectedWell(slot.well)}
                        title={
                          slot.container
                            ? `${slot.well}: ${entity?.registryId ?? slot.container.barcode} (${slot.container.volumeUl} uL)`
                            : `${slot.well}: Empty`
                        }
                        className={`flex flex-col items-center justify-center rounded border p-1 text-center transition-all ${
                          isSelected
                            ? "ring-2 ring-indigo-400 border-indigo-400"
                            : p.borderSubtle
                        } ${
                          slot.container
                            ? p.isDark
                              ? "bg-white/[0.06] hover:bg-white/[0.11]"
                              : "bg-white hover:bg-slate-50 shadow-2xs"
                            : p.isDark
                              ? "bg-white/[0.015] hover:bg-white/[0.04] opacity-70"
                              : "bg-slate-100/70 hover:bg-slate-200/70"
                        }`}
                        style={
                          accent
                            ? {
                                borderTopWidth: 3,
                                borderTopColor: accent,
                              }
                            : undefined
                        }
                      >
                        <span className={`font-mono text-[10px] font-semibold ${p.textMuted}`}>
                          {slot.well}
                        </span>
                        {slot.container ? (
                          <>
                            <span className="max-w-full truncate font-mono text-[9px] font-bold">
                              {entity?.registryId ?? slot.container.barcode.slice(-4)}
                            </span>
                            {activeBox.cols <= 12 && (
                              <span className={`font-mono text-[9px] ${p.textMuted}`}>
                                {slot.container.volumeUl}µL
                              </span>
                            )}
                          </>
                        ) : (
                          <span className={`text-[9px] ${p.textMuted}`}>—</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 1-Click Printer & Liquid-Handler Automation Bar */}
              <div className={`mt-3 border-t pt-2.5 ${p.border}`}>
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className={`flex items-center gap-1.5 font-semibold uppercase tracking-wider ${p.textMuted}`}>
                    <Bot className="h-3.5 w-3.5 text-cyan-400" />
                    Labels & Liquid-Handler Export
                  </span>
                  <span className={p.textMuted}>
                    {worklistQueue.length > 0 ? (
                      <>
                        Queue: <strong>{worklistQueue.length}</strong> wells{" "}
                        <button
                          type="button"
                          onClick={() => setWorklistQueue([])}
                          className="ml-1 text-rose-400 hover:underline"
                        >
                          Clear
                        </button>
                      </>
                    ) : (
                      "Using all occupied wells in box"
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => openExport("echo")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Download className="h-3 w-3 text-cyan-400" />
                    Echo Acoustic CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => openExport("opentrons_ot2")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Bot className="h-3 w-3 text-indigo-400" />
                    Opentrons OT-2 (.py)
                  </button>
                  <button
                    type="button"
                    onClick={() => openExport("opentrons_flex")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Bot className="h-3 w-3 text-emerald-400" />
                    Opentrons Flex (.py)
                  </button>
                  <button
                    type="button"
                    onClick={() => openExport("hamilton")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Download className="h-3 w-3 text-amber-400" />
                    Hamilton / Tecan CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => openExport("zpl_box")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Printer className="h-3 w-3" />
                    Box ZPL Labels
                  </button>
                  <button
                    type="button"
                    onClick={() => openExport("csv")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Download className="h-3 w-3" />
                    Box CSV
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className={`flex h-full items-center justify-center text-xs ${p.textMuted}`}>
              Create or select a freezer box or 96-well plate to inspect its grid.
            </div>
          )}
        </div>

        {/* Right: Well / Container Inspector & Actions */}
        <div className={`flex min-h-0 flex-col overflow-auto rounded-lg border p-3.5 lg:col-span-4 ${p.surface} ${p.border}`}>
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TestTube2 className="h-4 w-4 text-emerald-400" />
              <h3 className={`text-sm font-semibold ${p.textPrimary}`}>
                Slot {selectedWell}
              </h3>
            </div>
            {selectedContainer && (
              <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                {selectedContainer.barcode}
              </span>
            )}
          </div>

          {selectedContainer ? (
            <div className="space-y-4">
              {/* Entity & Metrics */}
              <div className={`rounded-md border p-3 text-xs ${p.surfaceElevated} ${p.borderSubtle}`}>
                {selectedContainerEntity ? (
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-indigo-400">
                        {selectedContainerEntity.registryId}
                      </span>{" "}
                      <span className={`font-semibold ${p.textPrimary}`}>
                        {selectedContainerEntity.name}
                      </span>
                    </div>
                    {onSelectEntity && (
                      <button
                        type="button"
                        onClick={() => onSelectEntity(selectedContainerEntity.id)}
                        className="text-[11px] text-indigo-400 hover:underline"
                      >
                        Inspect
                      </button>
                    )}
                  </div>
                ) : (
                  <div className={`mb-2 ${p.textMuted}`}>Unlinked container</div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className={`rounded border p-1.5 ${p.borderSubtle}`}>
                    <div className={`text-[10px] ${p.textMuted}`}>Volume</div>
                    <div className="font-mono text-sm font-bold">
                      {selectedContainer.volumeUl} uL
                    </div>
                  </div>
                  <div className={`rounded border p-1.5 ${p.borderSubtle}`}>
                    <div className={`text-[10px] ${p.textMuted}`}>Conc.</div>
                    <div className="font-mono text-sm font-bold">
                      {selectedContainer.concentrationNgUl ?? "—"}
                      <span className="ml-0.5 text-[10px] font-normal">
                        {selectedContainer.concentrationNgUl !== undefined
                          ? selectedContainer.concentrationUnit ?? "ng/uL"
                          : ""}
                      </span>
                    </div>
                  </div>
                  <div className={`rounded border p-1.5 ${p.borderSubtle}`}>
                    <div className={`text-[10px] ${p.textMuted}`}>Freeze-Thaw</div>
                    <div className="font-mono text-sm font-bold">
                      {selectedContainer.freezeThawCount}×
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {selectedContainer.status === "checked_out" ? (
                    <button
                      type="button"
                      onClick={() => {
                        db.checkinContainer(selectedContainer.id, { volumeUsedUl: 0 });
                        onMutate();
                      }}
                      className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
                    >
                      <LogIn className="h-3 w-3" />
                      Check In
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        db.checkoutContainer(selectedContainer.id);
                        onMutate();
                      }}
                      className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                    >
                      <LogOut className="h-3 w-3" />
                      Check Out
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleQueueWell(selectedContainer)}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Plus className="h-3 w-3" />
                    Queue Worklist
                  </button>

                  <button
                    type="button"
                    onClick={() => openExport("zpl_well")}
                    className={`flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    <Printer className="h-3 w-3" />
                    ZPL Label
                  </button>
                </div>
              </div>

              {/* Aliquot / Transfer Form */}
              <form
                onSubmit={handleTransfer}
                className={`space-y-2.5 rounded-md border p-3 text-xs ${p.surfaceElevated} ${p.borderSubtle}`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <ArrowRightLeft className="h-3.5 w-3.5 text-cyan-400" />
                  Aliquot / Transfer Volume
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                      Volume (uL)
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.1"
                      max={selectedContainer.volumeUl}
                      value={transferVolumeUl}
                      onChange={(e) => setTransferVolumeUl(Number(e.target.value))}
                      className={`w-full rounded px-2 py-1 font-mono text-xs ${p.input}`}
                    />
                  </div>
                  <div>
                    <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                      Target Well
                    </label>
                    <input
                      type="text"
                      value={transferTargetWell}
                      onChange={(e) => setTransferTargetWell(e.target.value.toUpperCase())}
                      placeholder="B2"
                      className={`w-full rounded px-2 py-1 font-mono text-xs ${p.input}`}
                    />
                  </div>
                </div>
                <div>
                  <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                    Destination Box / Plate
                  </label>
                  <select
                    value={transferTargetBoxId}
                    onChange={(e) => setTransferTargetBoxId(e.target.value)}
                    className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                  >
                    {boxes.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.format})
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={incrementFt}
                    onChange={(e) => setIncrementFt(e.target.checked)}
                  />
                  Increment source freeze-thaw counter
                </label>
                <button
                  type="submit"
                  disabled={selectedContainer.volumeUl <= 0}
                  className={`w-full rounded py-1.5 text-xs font-medium disabled:opacity-40 ${p.buttonPrimary}`}
                >
                  Transfer Aliquot
                </button>
              </form>

              {/* Recent Audit Ledger */}
              <div>
                <h4 className={`mb-1 text-[10px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                  Container Audit Ledger
                </h4>
                <div className="space-y-1 text-[11px]">
                  {db
                    .getLedger(selectedContainer.id)
                    .slice(-5)
                    .reverse()
                    .map((entry) => (
                      <div
                        key={entry.id}
                        className={`flex items-center justify-between rounded border px-2 py-1 ${p.surfaceElevated} ${p.borderSubtle}`}
                      >
                        <span className="capitalize">{entry.action}</span>
                        <span className="font-mono">
                          {entry.deltaVolumeUl > 0 ? `+${entry.deltaVolumeUl}` : entry.deltaVolumeUl} uL →{" "}
                          {entry.volumeAfterUl} uL
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          ) : (
            /* Empty Slot -> Place New Tube Form */
            <form
              onSubmit={handlePlaceContainer}
              className={`space-y-2.5 rounded-md border p-3 text-xs ${p.surfaceElevated} ${p.borderSubtle}`}
            >
              <div className={`text-xs ${p.textMuted}`}>
                Empty slot in <strong>{activeBox?.name}</strong>. Place a sample or plasmid aliquot here:
              </div>
              <div>
                <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                  Registry Entity
                </label>
                <select
                  value={placeEntityId}
                  onChange={(e) => setPlaceEntityId(e.target.value)}
                  className={`w-full rounded px-2 py-1.5 text-xs ${p.input}`}
                >
                  <option value="">Unlinked Tube</option>
                  {entities.map((ent) => (
                    <option key={ent.id} value={ent.id}>
                      {ent.registryId} — {ent.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                    Volume (uL)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={placeVolumeUl}
                    onChange={(e) => setPlaceVolumeUl(Number(e.target.value))}
                    className={`w-full rounded px-2 py-1 font-mono text-xs ${p.input}`}
                  />
                </div>
                <div>
                  <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                    Conc. (ng/uL)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={placeConcNgUl}
                    onChange={(e) => setPlaceConcNgUl(Number(e.target.value))}
                    className={`w-full rounded px-2 py-1 font-mono text-xs ${p.input}`}
                  />
                </div>
              </div>
              <div>
                <label className={`mb-1 block text-[10px] ${p.textMuted}`}>
                  Lot Number (optional)
                </label>
                <input
                  type="text"
                  value={placeLot}
                  onChange={(e) => setPlaceLot(e.target.value)}
                  placeholder="LOT-2026-01"
                  className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                />
              </div>
              <button
                type="submit"
                className={`w-full rounded py-1.5 text-xs font-medium ${p.buttonPrimary}`}
              >
                Place Tube in {selectedWell}
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Export Preview Drawer */}
      {exportPreview && (
        <div className={`rounded-lg border p-3 ${p.surfaceElevated} ${p.border}`}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold">{exportPreview.title}</div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(exportPreview.content);
                  setCopiedPreview(true);
                  setTimeout(() => setCopiedPreview(false), 1500);
                }}
                className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs ${p.buttonSecondary}`}
              >
                {copiedPreview ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedPreview ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTextFile(
                    exportPreview.filename,
                    exportPreview.content,
                    exportPreview.mime
                  )
                }
                className={`flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium ${p.buttonPrimary}`}
              >
                <Download className="h-3.5 w-3.5" />
                Download {exportPreview.filename}
              </button>
              <button
                type="button"
                onClick={() => setExportPreview(null)}
                className={`rounded px-2 py-1 text-xs ${p.buttonGhost}`}
              >
                Close
              </button>
            </div>
          </div>
          <pre className={`max-h-40 overflow-auto rounded border p-2.5 font-mono text-[11px] ${p.input}`}>
            {exportPreview.content}
          </pre>
        </div>
      )}
    </div>
  );
};
