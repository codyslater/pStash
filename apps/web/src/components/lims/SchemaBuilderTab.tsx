import React, { useEffect, useState } from "react";
import { Layers, Plus, Save, Trash2 } from "lucide-react";
import type {
  EntitySchema,
  LimsDatabase,
  SchemaFieldDefinition,
  SchemaFieldType,
} from "@pvault/lims-core";
import type { LimsPalette } from "./limsTheme";

export interface SchemaBuilderTabProps {
  db: LimsDatabase;
  palette: LimsPalette;
  onMutate: () => void;
  onNotify?: (toast: {
    kind: "info" | "success" | "warning" | "error";
    title: string;
    description?: string;
  }) => void;
}

const FIELD_TYPES: Array<{ value: SchemaFieldType; label: string }> = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "dropdown", label: "Dropdown" },
  { value: "boolean", label: "Boolean" },
  { value: "date", label: "Date" },
  { value: "entity_link", label: "Entity Link (1:1)" },
  { value: "multi_link", label: "Multi Link (1:N)" },
  { value: "sequence_ref", label: "Sequence Ref" },
];

export const SchemaBuilderTab: React.FC<SchemaBuilderTabProps> = ({
  db,
  palette: p,
  onMutate,
  onNotify,
}) => {
  const schemas = db.listSchemas();
  const [selectedSchemaId, setSelectedSchemaId] = useState<string>(
    schemas[0]?.id ?? ""
  );
  const selectedSchema = schemas.find((s) => s.id === selectedSchemaId) ?? schemas[0];

  const [draftFields, setDraftFields] = useState<SchemaFieldDefinition[]>(
    selectedSchema?.fields ?? []
  );
  const [draftDescription, setDraftDescription] = useState(
    selectedSchema?.description ?? ""
  );

  // Create Schema form
  const [showNewSchema, setShowNewSchema] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPrefix, setNewPrefix] = useState("");
  const [newColor, setNewColor] = useState("#06B6D4");
  const [newDescription, setNewDescription] = useState("");

  useEffect(() => {
    if (selectedSchema) {
      setDraftFields(structuredClone(selectedSchema.fields));
      setDraftDescription(selectedSchema.description ?? "");
    }
  }, [selectedSchema?.id]);

  const handleCreateSchema = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = db.createSchema({
        name: newName,
        prefix: newPrefix,
        color: newColor,
        description: newDescription || undefined,
        fields: [
          {
            key: "notes",
            label: "Notes",
            type: "text",
          },
        ],
      });
      setSelectedSchemaId(created.id);
      setNewName("");
      setNewPrefix("");
      setNewDescription("");
      setShowNewSchema(false);
      onMutate();
      onNotify?.({
        kind: "success",
        title: `Created schema ${created.prefix} (${created.name})`,
      });
    } catch (err) {
      onNotify?.({
        kind: "error",
        title: "Schema creation failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveFields = () => {
    if (!selectedSchema) return;
    const sanitized = draftFields
      .filter((f) => f.label.trim() && f.key.trim())
      .map((f) => ({
        ...f,
        key: f.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_"),
        label: f.label.trim(),
      }));

    db.updateSchema(selectedSchema.id, {
      description: draftDescription,
      fields: sanitized,
    });
    onMutate();
    onNotify?.({
      kind: "success",
      title: `Saved ${selectedSchema.prefix} schema`,
      description: `${sanitized.length} typed fields updated`,
    });
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Left: Schema List */}
      <div className={`flex min-h-0 flex-col rounded-lg border p-3 lg:col-span-4 ${p.surface} ${p.border}`}>
        <div className="mb-2 flex items-center justify-between">
          <h3 className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider ${p.textMuted}`}>
            <Layers className="h-3.5 w-3.5" />
            Entity Schemas ({schemas.length})
          </h3>
          <button
            type="button"
            onClick={() => setShowNewSchema((v) => !v)}
            className={`flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${p.buttonPrimary}`}
          >
            <Plus className="h-3 w-3" />
            New Schema
          </button>
        </div>

        {showNewSchema && (
          <form
            onSubmit={handleCreateSchema}
            className={`mb-3 space-y-2 rounded-md border p-2.5 text-xs ${p.surfaceElevated} ${p.border}`}
          >
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Name (e.g. Virus)"
                className={`col-span-2 rounded px-2 py-1 text-xs ${p.input}`}
              />
              <input
                type="text"
                required
                maxLength={6}
                value={newPrefix}
                onChange={(e) => setNewPrefix(e.target.value.toUpperCase())}
                placeholder="VIR"
                className={`rounded px-2 py-1 font-mono text-xs uppercase ${p.input}`}
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={newColor}
                onChange={(e) => setNewColor(e.target.value)}
                className="h-7 w-9 cursor-pointer rounded border border-white/10 bg-transparent"
              />
              <input
                type="text"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Description..."
                className={`flex-1 rounded px-2 py-1 text-xs ${p.input}`}
              />
            </div>
            <button
              type="submit"
              className={`w-full rounded py-1 text-xs font-medium ${p.buttonPrimary}`}
            >
              Create Schema
            </button>
          </form>
        )}

        <div className="min-h-0 flex-1 space-y-1.5 overflow-auto pr-1">
          {schemas.map((s: EntitySchema) => {
            const active = selectedSchema?.id === s.id;
            const count = db.listEntities({ schemaId: s.id }).length;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedSchemaId(s.id)}
                className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                  active ? p.pillActive : p.pillIdle
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <div>
                    <div className="font-semibold">
                      <span className="mr-1.5 font-mono">{s.prefix}</span>
                      {s.name}
                    </div>
                    <div className={`text-[10px] ${p.textMuted}`}>
                      {s.fields.length} fields • Next: {s.prefix}-
                      {String(s.nextSeqNumber).padStart(4, "0")}
                    </div>
                  </div>
                </div>
                <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${p.badgeNeutral}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Typed Field Editor */}
      <div className={`flex min-h-0 flex-col rounded-lg border p-4 lg:col-span-8 ${p.surface} ${p.border}`}>
        {selectedSchema ? (
          <>
            <div className={`mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3 ${p.border}`}>
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className="rounded px-2 py-0.5 font-mono text-xs font-bold text-white"
                    style={{ backgroundColor: selectedSchema.color }}
                  >
                    {selectedSchema.prefix}
                  </span>
                  <h2 className={`text-base font-semibold ${p.textPrimary}`}>
                    {selectedSchema.name} Schema Fields
                  </h2>
                </div>
                <input
                  type="text"
                  value={draftDescription}
                  onChange={(e) => setDraftDescription(e.target.value)}
                  placeholder="Schema description..."
                  className={`mt-1.5 w-80 max-w-full rounded px-2 py-1 text-xs ${p.input}`}
                />
              </div>

              <div className="flex items-center gap-2">
                {!selectedSchema.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        db.deleteSchema(selectedSchema.id);
                        setSelectedSchemaId(schemas[0]?.id ?? "");
                        onMutate();
                      } catch (err) {
                        onNotify?.({
                          kind: "error",
                          title: "Cannot delete schema",
                          description: err instanceof Error ? err.message : String(err),
                        });
                      }
                    }}
                    className={`flex items-center gap-1 rounded px-2.5 py-1.5 text-xs ${p.buttonSecondary}`}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                    Delete
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setDraftFields((prev) => [
                      ...prev,
                      {
                        key: `field_${prev.length + 1}`,
                        label: "New Field",
                        type: "text",
                      },
                    ])
                  }
                  className={`flex items-center gap-1 rounded px-2.5 py-1.5 text-xs ${p.buttonSecondary}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Field
                </button>
                <button
                  type="button"
                  onClick={handleSaveFields}
                  className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs font-medium ${p.buttonPrimary}`}
                >
                  <Save className="h-3.5 w-3.5" />
                  Save Schema
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
              {draftFields.map((field, idx) => (
                <div
                  key={`${field.key}_${idx}`}
                  className={`grid grid-cols-1 items-center gap-2 rounded-md border p-2.5 text-xs md:grid-cols-12 ${p.surfaceElevated} ${p.borderSubtle}`}
                >
                  <div className="md:col-span-3">
                    <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                      Label
                    </label>
                    <input
                      type="text"
                      value={field.label}
                      onChange={(e) => {
                        const label = e.target.value;
                        setDraftFields((prev) =>
                          prev.map((f, i) => (i === idx ? { ...f, label } : f))
                        );
                      }}
                      className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                      Key
                    </label>
                    <input
                      type="text"
                      value={field.key}
                      onChange={(e) => {
                        const key = e.target.value;
                        setDraftFields((prev) =>
                          prev.map((f, i) => (i === idx ? { ...f, key } : f))
                        );
                      }}
                      className={`w-full rounded px-2 py-1 font-mono text-[11px] ${p.input}`}
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                      Field Type
                    </label>
                    <select
                      value={field.type}
                      onChange={(e) => {
                        const type = e.target.value as SchemaFieldType;
                        setDraftFields((prev) =>
                          prev.map((f, i) => (i === idx ? { ...f, type } : f))
                        );
                      }}
                      className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                    >
                      {FIELD_TYPES.map((ft) => (
                        <option key={ft.value} value={ft.value}>
                          {ft.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-3">
                    {field.type === "dropdown" ? (
                      <>
                        <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                          Options (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={(field.options ?? []).join(", ")}
                          onChange={(e) => {
                            const options = e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean);
                            setDraftFields((prev) =>
                              prev.map((f, i) => (i === idx ? { ...f, options } : f))
                            );
                          }}
                          className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                        />
                      </>
                    ) : field.type === "entity_link" || field.type === "multi_link" ? (
                      <>
                        <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                          Target Prefix (optional)
                        </label>
                        <input
                          type="text"
                          value={field.targetSchemaPrefix ?? ""}
                          onChange={(e) => {
                            const targetSchemaPrefix =
                              e.target.value.toUpperCase() || undefined;
                            setDraftFields((prev) =>
                              prev.map((f, i) =>
                                i === idx ? { ...f, targetSchemaPrefix } : f
                              )
                            );
                          }}
                          placeholder="PLM, OLG..."
                          className={`w-full rounded px-2 py-1 font-mono text-xs uppercase ${p.input}`}
                        />
                      </>
                    ) : (
                      <>
                        <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
                          Unit (optional)
                        </label>
                        <input
                          type="text"
                          value={field.unit ?? ""}
                          onChange={(e) => {
                            const unit = e.target.value || undefined;
                            setDraftFields((prev) =>
                              prev.map((f, i) => (i === idx ? { ...f, unit } : f))
                            );
                          }}
                          placeholder="bp, ng/uL, °C"
                          className={`w-full rounded px-2 py-1 text-xs ${p.input}`}
                        />
                      </>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 md:col-span-1">
                    <label className="flex items-center gap-1 text-[11px]" title="Required">
                      <input
                        type="checkbox"
                        checked={Boolean(field.required)}
                        onChange={(e) => {
                          const required = e.target.checked;
                          setDraftFields((prev) =>
                            prev.map((f, i) => (i === idx ? { ...f, required } : f))
                          );
                        }}
                      />
                      Req
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftFields((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Remove field"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
};
