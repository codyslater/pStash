import React, { useMemo, useState } from "react";
import type { Construct, MoleculeType, Topology } from "@pstash/bio-core";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Dna,
  FlaskConical,
  GitBranch,
  MapPin,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  DuplicateSequenceError,
  type AssayType,
  type LimsDatabase,
  type RegistryEntity,
  type SchemaFieldDefinition,
  type SchemaFieldValue,
} from "@pstash/lims-core";
import type { LimsPalette } from "./limsTheme";

export interface RegistryTabProps {
  db: LimsDatabase;
  palette: LimsPalette;
  activeConstruct?: Construct | null;
  selectedEntityId?: string | null;
  onSelectEntity: (entityId: string | null) => void;
  onMutate: () => void;
  onSelectConstruct?: (constructId: string) => void;
  onJumpToBox?: (boxId: string) => void;
  onNotify?: (toast: {
    kind: "info" | "success" | "warning" | "error";
    title: string;
    description?: string;
  }) => void;
}

export const RegistryTab: React.FC<RegistryTabProps> = ({
  db,
  palette: p,
  activeConstruct,
  selectedEntityId,
  onSelectEntity,
  onMutate,
  onSelectConstruct,
  onJumpToBox,
  onNotify,
}) => {
  const [prefixFilter, setPrefixFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  // Create Entity Form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createPrefix, setCreatePrefix] = useState("PLM");
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createSeq, setCreateSeq] = useState("");
  const [createTopology, setCreateTopology] = useState<Topology>("circular");
  const [createMolecule, setCreateMolecule] = useState<MoleculeType>("dsDNA");
  const [createFields, setCreateFields] = useState<Record<string, SchemaFieldValue>>({});
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Quick Assay Form
  const [showAssayForm, setShowAssayForm] = useState(false);
  const [assayName, setAssayName] = useState("Sanger Sequencing QC");
  const [assayType, setAssayType] = useState<AssayType>("sanger_qc");
  const [assayPassed, setAssayPassed] = useState<boolean>(true);
  const [assayMetricsText, setAssayMetricsText] = useState('{"identity_pct": 100, "a260_a280": 1.87}');
  const [assayNotes, setAssayNotes] = useState("");

  const schemas = db.listSchemas();
  const allEntities = db.listEntities();

  const filteredEntities = useMemo(() => {
    return db
      .listEntities({
        prefix: prefixFilter === "ALL" ? undefined : prefixFilter,
        query,
      })
      .filter((e) => (showArchived ? true : e.status !== "archived"));
  }, [db, prefixFilter, query, showArchived, allEntities.length]);

  const selectedEntity: RegistryEntity | undefined = useMemo(() => {
    if (selectedEntityId) {
      const found = db.getEntity(selectedEntityId);
      if (found) return found;
    }
    return filteredEntities[0];
  }, [db, selectedEntityId, filteredEntities]);

  const selectedSchema = selectedEntity
    ? db.getSchema(selectedEntity.schemaId)
    : undefined;

  const activeConstructDup = useMemo(() => {
    if (!activeConstruct?.sequence) return null;
    return db.findDuplicateBySequence(
      activeConstruct.sequence,
      activeConstruct.topology,
      activeConstruct.moleculeType
    );
  }, [db, activeConstruct, allEntities.length]);

  const liveCreateDup = useMemo(() => {
    if (!showCreateForm || !createSeq.trim()) return null;
    return db.findDuplicateBySequence(createSeq, createTopology, createMolecule);
  }, [db, showCreateForm, createSeq, createTopology, createMolecule, allEntities.length]);

  const createSchema = db.getSchema(createPrefix) ?? schemas[0];

  const handleRegisterActiveConstruct = () => {
    if (!activeConstruct) return;
    try {
      const entity = db.registerConstruct(activeConstruct, {
        allowDuplicateSequence: Boolean(activeConstructDup),
      });
      onMutate();
      onSelectEntity(entity.id);
      onNotify?.({
        kind: "success",
        title: `Registered ${entity.registryId}`,
        description: `${entity.name} added to Bio-Registry`,
      });
    } catch (err) {
      onNotify?.({
        kind: "error",
        title: "Registration failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleCreateEntity = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!createName.trim()) {
      setCreateError("Entity name is required.");
      return;
    }
    try {
      const entity = db.registerEntity({
        schemaIdOrPrefix: createSchema.prefix,
        name: createName.trim(),
        description: createDescription.trim() || undefined,
        sequence: createSeq.trim() || undefined,
        topology: createSeq.trim() ? createTopology : undefined,
        moleculeType: createSeq.trim() ? createMolecule : undefined,
        fields: createFields,
        allowDuplicateSequence: allowDuplicate,
      });
      onMutate();
      onSelectEntity(entity.id);
      setShowCreateForm(false);
      setCreateName("");
      setCreateDescription("");
      setCreateSeq("");
      setCreateFields({});
      setAllowDuplicate(false);
      onNotify?.({
        kind: "success",
        title: `Registered ${entity.registryId}`,
        description: entity.name,
      });
    } catch (err) {
      if (err instanceof DuplicateSequenceError) {
        setCreateError(
          `Canonical sequence duplicate: matches ${err.match.matchedEntity.registryId} (${err.match.matchedEntity.name}). Enable "Allow duplicate sequence" to register a separate lot.`
        );
      } else {
        setCreateError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleRecordAssay = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEntity) return;
    let metrics: Record<string, string | number | boolean> = {};
    try {
      metrics = JSON.parse(assayMetricsText || "{}") as Record<
        string,
        string | number | boolean
      >;
    } catch {
      onNotify?.({
        kind: "error",
        title: "Invalid metrics JSON",
        description: 'Example: {"identity_pct": 100}',
      });
      return;
    }
    db.recordAssayResult({
      entityIdOrRegistryId: selectedEntity.id,
      assayName,
      assayType,
      passed: assayPassed,
      metrics,
      notes: assayNotes || undefined,
    });
    onMutate();
    setShowAssayForm(false);
    setAssayNotes("");
    onNotify?.({
      kind: "success",
      title: "Assay result linked",
      description: `${assayName} logged for ${selectedEntity.registryId}`,
    });
  };

  const renderSchemaFieldInput = (field: SchemaFieldDefinition) => {
    const val = createFields[field.key] ?? field.defaultValue ?? "";
    switch (field.type) {
      case "dropdown":
        return (
          <select
            value={String(val)}
            onChange={(e) =>
              setCreateFields((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
            className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
          >
            <option value="">Select {field.label}...</option>
            {(field.options ?? []).map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        );
      case "boolean":
        return (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={Boolean(val)}
              onChange={(e) =>
                setCreateFields((prev) => ({ ...prev, [field.key]: e.target.checked }))
              }
              className="rounded border-slate-500 text-indigo-500"
            />
            <span className={p.textSecondary}>Yes / Verified</span>
          </label>
        );
      case "number":
        return (
          <input
            type="number"
            step="any"
            value={val === "" || val === undefined ? "" : Number(val)}
            onChange={(e) =>
              setCreateFields((prev) => ({
                ...prev,
                [field.key]: e.target.value === "" ? undefined : Number(e.target.value),
              }))
            }
            placeholder={field.unit ? `Value (${field.unit})` : "Numeric value"}
            className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
          />
        );
      case "date":
        return (
          <input
            type="date"
            value={String(val)}
            onChange={(e) =>
              setCreateFields((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
            className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
          />
        );
      case "entity_link": {
        const candidates = db.listEntities({
          prefix: field.targetSchemaPrefix,
        });
        return (
          <select
            value={String(val)}
            onChange={(e) =>
              setCreateFields((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
            className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
          >
            <option value="">None</option>
            {candidates.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.registryId} — {ent.name}
              </option>
            ))}
          </select>
        );
      }
      case "multi_link": {
        const candidates = db.listEntities({ prefix: field.targetSchemaPrefix });
        const selected = Array.isArray(val) ? val.map(String) : [];
        return (
          <div className="flex flex-wrap gap-1.5">
            {candidates.slice(0, 12).map((ent) => {
              const active = selected.includes(ent.id);
              return (
                <button
                  key={ent.id}
                  type="button"
                  onClick={() => {
                    const next = active
                      ? selected.filter((id) => id !== ent.id)
                      : [...selected, ent.id];
                    setCreateFields((prev) => ({ ...prev, [field.key]: next }));
                  }}
                  className={`rounded px-2 py-0.5 text-[11px] font-mono transition-colors ${
                    active ? p.pillActive : p.pillIdle
                  }`}
                >
                  {ent.registryId}
                </button>
              );
            })}
            {candidates.length === 0 && (
              <span className={`text-[11px] ${p.textMuted}`}>No linkable entities yet</span>
            )}
          </div>
        );
      }
      default:
        return (
          <input
            type="text"
            value={String(val)}
            onChange={(e) =>
              setCreateFields((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
            placeholder={field.description ?? field.label}
            className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
          />
        );
    }
  };

  const lineage = selectedEntity ? db.getLineage(selectedEntity.id) : null;
  const containers = selectedEntity
    ? db.listContainers({ entityId: selectedEntity.id })
    : [];
  const assays = selectedEntity
    ? db.listAssayResultsForEntity(selectedEntity.id)
    : [];

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Top Toolbar */}
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 ${p.surface} ${p.border}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPrefixFilter("ALL")}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              prefixFilter === "ALL" ? p.pillActive : p.pillIdle
            }`}
          >
            All ({allEntities.filter((e) => showArchived || e.status !== "archived").length})
          </button>
          {schemas.map((schema) => {
            const count = allEntities.filter(
              (e) =>
                e.prefix === schema.prefix &&
                (showArchived || e.status !== "archived")
            ).length;
            return (
              <button
                key={schema.id}
                type="button"
                onClick={() => setPrefixFilter(schema.prefix)}
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  prefixFilter === schema.prefix ? p.pillActive : p.pillIdle
                }`}
              >
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: schema.color }}
                />
                <span className="font-mono">{schema.prefix}</span>
                <span className="opacity-70">({count})</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className={`pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 ${p.textMuted}`} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search ID, name, resistance..."
              className={`w-56 rounded-md py-1.5 pl-8 pr-2.5 text-xs ${p.input}`}
            />
          </div>

          <label className={`flex items-center gap-1.5 text-xs ${p.textMuted}`}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded"
            />
            Archived
          </label>

          {activeConstruct && (
            <button
              type="button"
              onClick={handleRegisterActiveConstruct}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${
                activeConstructDup ? p.buttonSecondary : p.buttonPrimary
              }`}
              title={
                activeConstructDup
                  ? `Already registered as ${activeConstructDup.matchedEntity.registryId}`
                  : `Register ${activeConstruct.name} in Bio-Registry`
              }
            >
              <Sparkles className="h-3.5 w-3.5" />
              {activeConstructDup
                ? `Duplicate (${activeConstructDup.matchedEntity.registryId})`
                : `Register "${activeConstruct.name}"`}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${p.buttonPrimary}`}
          >
            <Plus className="h-3.5 w-3.5" />
            New Entity
          </button>
        </div>
      </div>

      {/* Create Entity Drawer */}
      {showCreateForm && (
        <form
          onSubmit={handleCreateEntity}
          className={`rounded-lg border p-3.5 ${p.surfaceElevated} ${p.border}`}
        >
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Dna className="h-4 w-4 text-indigo-400" />
              <h3 className={`text-sm font-semibold ${p.textPrimary}`}>
                Register New Bio-Entity
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className={`rounded px-2 py-0.5 text-xs ${p.buttonGhost}`}
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Schema Type
              </label>
              <select
                value={createSchema?.prefix ?? "PLM"}
                onChange={(e) => {
                  setCreatePrefix(e.target.value);
                  setCreateFields({});
                }}
                className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
              >
                {schemas.map((s) => (
                  <option key={s.id} value={s.prefix}>
                    {s.prefix} — {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Name *
              </label>
              <input
                type="text"
                required
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g. pLV-EF1a-Cas9-Puro"
                className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
              />
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Description
              </label>
              <input
                type="text"
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                placeholder="Notes or summary"
                className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
              />
            </div>
          </div>

          {/* Sequence + Live Booth Canonical Duplicate Detection */}
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-4">
            <div className="md:col-span-2">
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Sequence (optional — enables Booth circular deduplication)
              </label>
              <textarea
                rows={2}
                value={createSeq}
                onChange={(e) => setCreateSeq(e.target.value)}
                placeholder="Paste DNA/RNA/protein sequence..."
                className={`w-full rounded-md px-2.5 py-1.5 font-mono text-xs ${p.input}`}
              />
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Topology
              </label>
              <select
                value={createTopology}
                onChange={(e) => setCreateTopology(e.target.value as Topology)}
                className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
              >
                <option value="circular">Circular</option>
                <option value="linear">Linear</option>
              </select>
            </div>
            <div>
              <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                Molecule
              </label>
              <select
                value={createMolecule}
                onChange={(e) => setCreateMolecule(e.target.value as MoleculeType)}
                className={`w-full rounded-md px-2.5 py-1.5 text-xs ${p.input}`}
              >
                <option value="dsDNA">dsDNA</option>
                <option value="ssDNA">ssDNA</option>
                <option value="RNA">RNA</option>
                <option value="protein">Protein</option>
              </select>
            </div>
          </div>

          {createSeq.trim() && (
            <div className="mt-2">
              {liveCreateDup ? (
                <div className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs ${p.badgeWarning}`}>
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Canonical duplicate detected: matches{" "}
                      <strong className="font-mono">{liveCreateDup.matchedEntity.registryId}</strong>{" "}
                      ({liveCreateDup.matchedEntity.name}) via{" "}
                      <span className="font-mono">{liveCreateDup.matchKind}</span>
                    </span>
                  </div>
                  <label className="flex items-center gap-1.5 font-medium">
                    <input
                      type="checkbox"
                      checked={allowDuplicate}
                      onChange={(e) => setAllowDuplicate(e.target.checked)}
                    />
                    Allow duplicate lot
                  </label>
                </div>
              ) : (
                <div className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${p.badgeSuccess}`}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Unique canonical sequence ({createTopology} {createMolecule})
                </div>
              )}
            </div>
          )}

          {/* Typed Schema Fields */}
          {createSchema && createSchema.fields.length > 0 && (
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3">
              {createSchema.fields
                .filter((f) => f.type !== "sequence_ref")
                .map((field) => (
                  <div key={field.key}>
                    <label className={`mb-1 block text-[11px] font-medium ${p.textSecondary}`}>
                      {field.label}
                      {field.required && <span className="ml-0.5 text-rose-400">*</span>}
                      {field.unit && (
                        <span className={`ml-1 ${p.textMuted}`}>({field.unit})</span>
                      )}
                    </label>
                    {renderSchemaFieldInput(field)}
                  </div>
                ))}
            </div>
          )}

          {createError && (
            <div className={`mt-2.5 flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${p.badgeDanger}`}>
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>{createError}</span>
            </div>
          )}

          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${p.buttonSecondary}`}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${p.buttonPrimary}`}
            >
              Register {createSchema?.prefix}-Next
            </button>
          </div>
        </form>
      )}

      {/* Split Master-Detail View */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Entity Table */}
        <div className={`flex min-h-0 flex-col overflow-hidden rounded-lg border lg:col-span-7 ${p.surface} ${p.border}`}>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className={`sticky top-0 z-10 border-b ${p.tableHeader}`}>
                <tr>
                  <th className="px-3 py-2 font-semibold">Registry ID</th>
                  <th className="px-3 py-2 font-semibold">Name</th>
                  <th className="px-3 py-2 font-semibold">Key Attributes</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${p.divider}`}>
                {filteredEntities.map((ent) => {
                  const sch = db.getSchema(ent.schemaId);
                  const active = selectedEntity?.id === ent.id;
                  const resistance = ent.fields["resistance"];
                  const sizeBp = ent.fields["size_bp"];
                  return (
                    <tr
                      key={ent.id}
                      onClick={() => onSelectEntity(ent.id)}
                      className={`cursor-pointer transition-colors ${
                        active
                          ? p.isDark
                            ? "bg-indigo-500/15"
                            : "bg-indigo-50/90"
                          : p.surfaceHover
                      }`}
                    >
                      <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                        <span
                          className="mr-2 inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: sch?.color ?? "#6366F1" }}
                        />
                        {ent.registryId}
                      </td>
                      <td className="px-3 py-2">
                        <div className={`font-medium ${p.textPrimary}`}>{ent.name}</div>
                        {ent.description && (
                          <div className={`line-clamp-1 text-[11px] ${p.textMuted}`}>
                            {ent.description}
                          </div>
                        )}
                      </td>
                      <td className={`px-3 py-2 text-[11px] ${p.textSecondary}`}>
                        <div className="flex flex-wrap gap-1.5">
                          {resistance ? (
                            <span className={`rounded border px-1.5 py-0.5 ${p.badgeNeutral}`}>
                              {String(resistance)}
                            </span>
                          ) : null}
                          {sizeBp ? (
                            <span className="font-mono">{String(sizeBp)} bp</span>
                          ) : null}
                          {ent.canonicalHash && (
                            <span className={`font-mono ${p.textMuted}`}>
                              #{ent.canonicalHash.slice(7, 13)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                            ent.status === "verified"
                              ? p.badgeSuccess
                              : ent.status === "archived"
                                ? p.badgeDanger
                                : p.badgeNeutral
                          }`}
                        >
                          {ent.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {filteredEntities.length === 0 && (
                  <tr>
                    <td colSpan={4} className={`px-4 py-8 text-center text-xs ${p.textMuted}`}>
                      No registry entities match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Entity Inspector */}
        <div className={`flex min-h-0 flex-col overflow-auto rounded-lg border p-3.5 lg:col-span-5 ${p.surface} ${p.border}`}>
          {selectedEntity ? (
            <div className="space-y-4">
              {/* Header */}
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className="rounded px-2 py-0.5 font-mono text-xs font-bold text-white"
                      style={{ backgroundColor: selectedSchema?.color ?? "#6366F1" }}
                    >
                      {selectedEntity.registryId}
                    </span>
                    <span className={`text-xs ${p.textMuted}`}>
                      {selectedSchema?.name}
                    </span>
                  </div>
                  <h3 className={`mt-1 text-base font-semibold ${p.textPrimary}`}>
                    {selectedEntity.name}
                  </h3>
                  {selectedEntity.description && (
                    <p className={`mt-0.5 text-xs ${p.textSecondary}`}>
                      {selectedEntity.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {selectedEntity.constructId && onSelectConstruct && (
                    <button
                      type="button"
                      onClick={() => onSelectConstruct(selectedEntity.constructId!)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${p.buttonSecondary}`}
                    >
                      Open Map
                    </button>
                  )}
                  {selectedEntity.status !== "archived" && (
                    <button
                      type="button"
                      onClick={() => {
                        db.archiveEntity(selectedEntity.id);
                        onMutate();
                      }}
                      title="Archive entity"
                      className={`rounded-md p-1.5 ${p.buttonGhost}`}
                    >
                      <Archive className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Canonical Hash & Sequence Meta */}
              {selectedEntity.canonicalHash && (
                <div className={`rounded-md border px-2.5 py-2 text-[11px] ${p.surfaceElevated} ${p.borderSubtle}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={p.textMuted}>Booth Canonical Hash</span>
                    <span className="font-mono text-indigo-400">
                      {selectedEntity.canonicalHash.slice(0, 24)}…
                    </span>
                  </div>
                  {selectedEntity.sequence && (
                    <div className={`mt-1 flex items-center justify-between ${p.textMuted}`}>
                      <span>
                        {selectedEntity.topology ?? "circular"} •{" "}
                        {selectedEntity.moleculeType ?? "dsDNA"}
                      </span>
                      <span className="font-mono">
                        {selectedEntity.sequence.length.toLocaleString()} bp
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Typed Fields */}
              <div>
                <h4 className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                  Schema Properties
                </h4>
                <div className={`divide-y rounded-md border text-xs ${p.surfaceElevated} ${p.borderSubtle} ${p.divider}`}>
                  {(selectedSchema?.fields ?? []).map((f) => {
                    const raw = selectedEntity.fields[f.key];
                    let display = "—";
                    if (raw !== undefined && raw !== null && raw !== "") {
                      if (f.type === "entity_link") {
                        const target = db.getEntity(String(raw));
                        display = target ? `${target.registryId} (${target.name})` : String(raw);
                      } else if (f.type === "multi_link" && Array.isArray(raw)) {
                        display =
                          raw
                            .map((id) => db.getEntity(String(id))?.registryId ?? String(id))
                            .join(", ") || "—";
                      } else if (typeof raw === "boolean") {
                        display = raw ? "Yes" : "No";
                      } else {
                        display = f.unit ? `${String(raw)} ${f.unit}` : String(raw);
                      }
                    }
                    return (
                      <div key={f.key} className="flex items-center justify-between gap-3 px-2.5 py-1.5">
                        <span className={p.textMuted}>{f.label}</span>
                        <span className={`text-right font-medium ${p.textPrimary}`}>
                          {display}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Lineage */}
              {lineage && (lineage.parents.length > 0 || lineage.children.length > 0) && (
                <div>
                  <h4 className={`mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                    <GitBranch className="h-3.5 w-3.5" />
                    Relational Lineage
                  </h4>
                  <div className="space-y-1.5 text-xs">
                    {lineage.parents.map(({ link, entity }) => (
                      <button
                        key={link.id}
                        type="button"
                        onClick={() => onSelectEntity(entity.id)}
                        className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left ${p.surfaceElevated} ${p.borderSubtle} ${p.surfaceHover}`}
                      >
                        <span>
                          <span className={`mr-1.5 text-[10px] uppercase ${p.textMuted}`}>
                            {link.relationship.replace(/_/g, " ")} →
                          </span>
                          <span className="font-mono font-semibold text-indigo-400">
                            {entity.registryId}
                          </span>{" "}
                          {entity.name}
                        </span>
                      </button>
                    ))}
                    {lineage.children.map(({ link, entity }) => (
                      <button
                        key={link.id}
                        type="button"
                        onClick={() => onSelectEntity(entity.id)}
                        className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left ${p.surfaceElevated} ${p.borderSubtle} ${p.surfaceHover}`}
                      >
                        <span>
                          <span className={`mr-1.5 text-[10px] uppercase ${p.textMuted}`}>
                            ← child ({link.relationship.replace(/_/g, " ")})
                          </span>
                          <span className="font-mono font-semibold text-emerald-400">
                            {entity.registryId}
                          </span>{" "}
                          {entity.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Physical Containers */}
              <div>
                <h4 className={`mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                  <MapPin className="h-3.5 w-3.5" />
                  Physical Aliquots ({containers.length})
                </h4>
                {containers.length > 0 ? (
                  <div className="space-y-1.5 text-xs">
                    {containers.map((c) => {
                      const box = db.getBox(c.boxId);
                      const locPath = box ? db.getLocationPath(box.locationId) : "";
                      return (
                        <div
                          key={c.id}
                          className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 ${p.surfaceElevated} ${p.borderSubtle}`}
                        >
                          <div>
                            <div className="font-medium">
                              <span className="font-mono text-indigo-400">{c.well}</span> •{" "}
                              {box?.name ?? c.boxId}
                            </div>
                            <div className={`text-[11px] ${p.textMuted}`}>
                              {locPath} • <span className="font-mono">{c.barcode}</span>
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono font-semibold">
                              {c.volumeUl} uL
                            </div>
                            <div className={`text-[10px] ${p.textMuted}`}>
                              FT: {c.freezeThawCount}
                              {onJumpToBox && box && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToBox(box.id)}
                                  className="ml-2 text-indigo-400 hover:underline"
                                >
                                  View Grid
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className={`rounded-md border border-dashed px-3 py-2 text-xs ${p.borderSubtle} ${p.textMuted}`}>
                    Not placed in any freezer box or plate yet.
                  </div>
                )}
              </div>

              {/* Linked Assay Results */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <h4 className={`flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                    <FlaskConical className="h-3.5 w-3.5" />
                    Assay Results ({assays.length})
                  </h4>
                  <button
                    type="button"
                    onClick={() => setShowAssayForm((v) => !v)}
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${p.buttonSecondary}`}
                  >
                    + Log Assay
                  </button>
                </div>

                {showAssayForm && (
                  <form
                    onSubmit={handleRecordAssay}
                    className={`mb-2 space-y-2 rounded-md border p-2.5 ${p.surfaceElevated} ${p.border}`}
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={assayName}
                        onChange={(e) => setAssayName(e.target.value)}
                        placeholder="Assay Name"
                        className={`rounded px-2 py-1 text-xs ${p.input}`}
                      />
                      <select
                        value={assayType}
                        onChange={(e) => setAssayType(e.target.value as AssayType)}
                        className={`rounded px-2 py-1 text-xs ${p.input}`}
                      >
                        <option value="sanger_qc">Sanger QC</option>
                        <option value="nanodrop">Nanodrop</option>
                        <option value="qpcr">qPCR</option>
                        <option value="elisa">ELISA</option>
                        <option value="flow">Flow Cytometry</option>
                        <option value="western">Western Blot</option>
                        <option value="mic">MIC Assay</option>
                        <option value="custom">Custom</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={assayPassed}
                          onChange={(e) => setAssayPassed(e.target.checked)}
                        />
                        QC Passed
                      </label>
                      <input
                        type="text"
                        value={assayMetricsText}
                        onChange={(e) => setAssayMetricsText(e.target.value)}
                        placeholder='Metrics JSON e.g. {"conc": 240}'
                        className={`flex-1 rounded px-2 py-1 font-mono text-[11px] ${p.input}`}
                      />
                    </div>
                    <input
                      type="text"
                      value={assayNotes}
                      onChange={(e) => setAssayNotes(e.target.value)}
                      placeholder="Notes (optional)"
                      className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowAssayForm(false)}
                        className={`rounded px-2 py-1 text-xs ${p.buttonGhost}`}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className={`rounded px-2.5 py-1 text-xs font-medium ${p.buttonPrimary}`}
                      >
                        Save Assay
                      </button>
                    </div>
                  </form>
                )}

                {assays.length > 0 ? (
                  <div className="space-y-1.5 text-xs">
                    {assays.map((a) => (
                      <div
                        key={a.id}
                        className={`rounded-md border px-2.5 py-2 ${p.surfaceElevated} ${p.borderSubtle}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{a.assayName}</span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              a.passed === true
                                ? p.badgeSuccess
                                : a.passed === false
                                  ? p.badgeDanger
                                  : p.badgeNeutral
                            }`}
                          >
                            {a.passed === true ? "PASS" : a.passed === false ? "FAIL" : "LOGGED"}
                          </span>
                        </div>
                        <div className={`mt-1 flex flex-wrap gap-2 font-mono text-[11px] ${p.textMuted}`}>
                          {Object.entries(a.metrics).map(([k, v]) => (
                            <span key={k}>
                              {k}: {String(v)}
                            </span>
                          ))}
                        </div>
                        {a.notes && (
                          <div className={`mt-1 text-[11px] ${p.textSecondary}`}>{a.notes}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className={`rounded-md border border-dashed px-3 py-2 text-xs ${p.borderSubtle} ${p.textMuted}`}>
                    No assays linked yet.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className={`flex h-full items-center justify-center text-xs ${p.textMuted}`}>
              Select a registry entity to inspect its properties, lineage, and physical stocks.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
