"use client";

/**
 * Accepted-output edit + version history + restore (DESIGN_SPEC §3.19,
 * UI-ADR-12, ADR-021, ARCHITECTURE §4.8.3, REQ-046–REQ-048).
 *
 * Mounted on every accepted-artifact view (`brief`, `canon`, `plan`,
 * `review`, `checklist`, `final_review`) it provides:
 *
 * - **Pencil / "Edit {kind}"**: an editable form seeded with the current
 *   accepted content. Strings get their own field; scalar-only objects
 *   (e.g. the brief's fields) flatten to one input per field; arrays and
 *   nested objects are structured JSON textareas with inline validation.
 *   Saving POSTs a NEW immutable `writer` version (`edited_from`,
 *   `stage_type`, `change_summary`) via `editArtifactVersion` — prior
 *   versions are never mutated (there is deliberately no content-update
 *   call anywhere in this module).
 * - **"What changed"**: the optional change note stored as `change_summary`.
 * - **"History"**: lists every version (`GET /artifacts/{id}/versions`,
 *   version/origin/timestamp/change-summary — text, never color alone),
 *   selects a version to view read-only with a client line-diff vs the
 *   current version, and offers **"Restore this version"** — a NEW version
 *   copying the chosen content (`POST …/versions/{n}/restore`).
 * - **Approved-stage edits**: when the stage was `approved` at save/restore
 *   time, the panel refreshes the served stages and this view shows the
 *   `needs_review` note (dependents are flagged server-side, never
 *   rewritten — REQ-047).
 *
 * §3.19 states: default → editing (dirty-tracked) → saving → saved | error
 * (role="alert", the form keeps the content, retry) → history → restoring.
 * Content is untrusted data: React text nodes only.
 */
import * as React from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  assembleEditedContent,
  describeVersionRow,
  diffLineTexts,
  editArtifactVersion,
  formatVersionContentForDisplay,
  getArtifactVersions,
  restoreArtifactVersion,
  seedEditFields,
  type ArtifactVersionInfo,
  type EditField,
} from "@/lib/api";

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

/** The panel's rehydrated accepted-artifact snapshot this control edits. */
export interface AcceptedVersionSnapshot {
  artifactId: number;
  versionNumber: number;
  /** Parsed JSON object of the current version content (null when the
   * server build does not return readable content — then editing hides). */
  content: Record<string, unknown> | null;
}

/* ------------------------------------------------------------ component */

type ViewMode = "default" | "editing" | "history";
type SaveStatus = "idle" | "saving" | "saved" | "error";

export default function OutputVersions({
  kind,
  stageType,
  /** The stage status served when this view renders (needs_review note key). */
  stageStatus,
  snapshot,
  /** Report the new current version back to the panel after save/restore. */
  onSaved,
  /** Ask the shell to re-fetch the workflow stages (needs_review flag). */
  onStagesChanged,
}: {
  kind: string;
  stageType: string;
  stageStatus: string;
  snapshot: AcceptedVersionSnapshot;
  onSaved: (versionNumber: number, content: Record<string, unknown> | null, raw: string) => void;
  onStagesChanged?: () => void | Promise<void>;
}) {
  const [mode, setMode] = React.useState<ViewMode>("default");
  const [fields, setFields] = React.useState<EditField[]>([]);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [changeSummary, setChangeSummary] = React.useState("");
  const [saveStatus, setSaveStatus] = React.useState<SaveStatus>("idle");
  const [savedVersion, setSavedVersion] = React.useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [failure, setFailure] = React.useState<string | null>(null);
  const [reviewNote, setReviewNote] = React.useState<string | null>(null);

  // History state.
  const [versions, setVersions] = React.useState<ArtifactVersionInfo[] | null>(null);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [historyError, setHistoryError] = React.useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = React.useState<number | null>(null);
  const [baseVersion, setBaseVersion] = React.useState<number | null>(null);
  const [restoring, setRestoring] = React.useState(false);
  const [restoreFailure, setRestoreFailure] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const headingRef = React.useRef<HTMLSpanElement>(null);

  const editable = snapshot.content !== null;
  const dirty =
    changeSummary.trim() !== "" ||
    fields.some((field) => (values[field.key] ?? field.seed) !== field.seed);

  const refreshHistory = React.useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const token = await getAccessToken();
      const list = await getArtifactVersions(snapshot.artifactId, token);
      setVersions([...list].sort((a, b) => b.version_number - a.version_number));
    } catch (err) {
      setVersions(null);
      setHistoryError(
        err instanceof Error ? err.message : "Failed to load the version history."
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [snapshot.artifactId]);

  function openHistory() {
    setMode("history");
    setSelectedVersion(null);
    setRestoreFailure(null);
    void refreshHistory();
  }

  function startEditing() {
    if (!snapshot.content) return;
    const seeded = seedEditFields(snapshot.content);
    setFields(seeded);
    setValues(Object.fromEntries(seeded.map((field) => [field.key, field.seed])));
    setChangeSummary("");
    setFieldErrors({});
    setFailure(null);
    setSaveStatus("idle");
    setSavedVersion(null);
    setMode("editing");
    headingRef.current?.focus();
  }

  /** Shared post-write handling: refresh the snapshot + stage flags (§3.19). */
  async function afterVersionWritten(versionNumber: number, raw: string, action: "edit" | "restore") {
    let parsed: Record<string, unknown> | null = null;
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    onSaved(versionNumber, parsed, raw);
    if (stageStatus === "approved") {
      // Server-side flag_edit_dependencies marks this stage + later approved
      // stages needs_review (REQ-047); refresh the served stages so the
      // panel badge and the left nav update.
      await onStagesChanged?.();
      setReviewNote(
        `This ${kind} ${action === "restore" ? "restore" : "edit"} changed an approved stage: it is now ` +
          `“Needs review” and every later approved stage is flagged too. Re-approving the stage pins ` +
          `${kind} v${versionNumber}. Dependent artifacts were flagged, never rewritten.`
      );
    } else {
      void onStagesChanged?.();
    }
  }

  async function handleSave() {
    if (!snapshot.content) return;
    const { content, errors } = assembleEditedContent(snapshot.content, values);
    setFieldErrors(errors);
    if (content === null) {
      setSaveStatus("error");
      setFailure("The form still holds everything — fix the highlighted JSON fields and save again.");
      return;
    }
    setSaveStatus("saving");
    setFailure(null);
    try {
      const token = await getAccessToken();
      const created = await editArtifactVersion(
        snapshot.artifactId,
        {
          content,
          editedFrom: snapshot.versionNumber,
          changeSummary,
          stageType,
        },
        token
      );
      setSavedVersion(created.version_number);
      setSaveStatus("saved");
      setReviewNote(null);
      await afterVersionWritten(created.version_number, content, "edit");
      setMode("default");
    } catch (err) {
      setSaveStatus("error");
      setFailure(
        err instanceof Error
          ? err.message
          : "The artifacts API request failed. No version was written."
      );
    }
  }

  async function handleRestore() {
    if (selectedVersion === null) return;
    setRestoring(true);
    setRestoreFailure(null);
    setReviewNote(null);
    try {
      const token = await getAccessToken();
      const restored = await restoreArtifactVersion(snapshot.artifactId, selectedVersion, token);
      const list = await getArtifactVersions(snapshot.artifactId, token);
      setVersions([...list].sort((a, b) => b.version_number - a.version_number));
      const latest = list.find((version) => version.version_number === restored.version_number) ?? null;
      const raw = latest && typeof latest.content === "string" ? latest.content : null;
      setNotice(
        `Restored v${selectedVersion} as ${kind} v${restored.version_number} — the historical version ` +
          `v${selectedVersion} was left untouched.`
      );
      setSelectedVersion(null);
      if (raw !== null) {
        await afterVersionWritten(restored.version_number, raw, "restore");
      } else {
        // Pre-change server: the version row exists but its content is not
        // returned — keep the panel's snapshot and just refresh stage flags.
        void onStagesChanged?.();
      }
    } catch (err) {
      setRestoreFailure(
        err instanceof Error
          ? `${err.message} Nothing was changed — the accepted version is untouched. You can retry.`
          : "The restore request failed. Nothing was changed — you can retry."
      );
    } finally {
      setRestoring(false);
    }
  }

  const selected = versions?.find((version) => version.version_number === selectedVersion) ?? null;
  const current = versions?.find((version) => version.version_number === snapshot.versionNumber) ?? null;
  const base = versions?.find((version) => version.version_number === (baseVersion ?? snapshot.versionNumber)) ?? current;
  const diff =
    selected && base && typeof selected.content === "string" && typeof base.content === "string"
      ? diffLineTexts(
          formatVersionContentForDisplay(base.content),
          formatVersionContentForDisplay(selected.content)
        )
      : null;

  return (
    <div className="mt-3">
      {/* Toolbar — pencil/edit + history on every accepted output (§3.19). */}
      <div className="flex flex-wrap items-center gap-3">
        <span ref={headingRef} tabIndex={-1} className="text-sm font-medium focus:outline-none">
          Version tools
        </span>
        <button
          type="button"
          onClick={mode === "editing" ? () => setMode("default") : startEditing}
          disabled={!editable}
          aria-pressed={mode === "editing"}
          aria-label={`Edit ${kind} — opens a form seeded with the accepted content`}
          className="rounded border border-indigo-600 bg-white px-3 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
        >
          {mode === "editing" ? "Close editor" : `✎ Edit ${kind}`}
        </button>
        <button
          type="button"
          onClick={mode === "history" ? () => setMode("default") : openHistory}
          aria-pressed={mode === "history"}
          aria-label={`History — list every ${kind} version with diff and restore`}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          {mode === "history" ? "Close history" : "History"}
        </button>
        <span className="text-xs text-gray-500">
          {snapshot.versionNumber > 0 ? `Current: ${kind} v${snapshot.versionNumber}` : ""} — every
          save adds a new version; stored versions are never modified in place.
        </span>
      </div>

      {!editable && (
        <p className="mt-2 text-xs text-gray-500" role="status">
          The accepted version is durable on the server, but this backend build does not return
          version content, so the edit form has nothing to seed from. History still lists the
          versions you have saved.
        </p>
      )}

      {/* Live announcements: saving / saved / needs-review / restore (WCAG 4.1.3). */}
      <div aria-live="polite" className="contents">
        {reviewNote && (
          <p className="mt-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            {reviewNote}
          </p>
        )}
        {savedVersion !== null && mode === "default" && (
          <p className="mt-2 text-sm text-green-800">Saved as {kind} v{savedVersion}.</p>
        )}
        {notice && <p className="mt-2 text-sm text-green-800">{notice}</p>}
      </div>

      {/* Editing state — field-structured form seeded with the content. */}
      {mode === "editing" && snapshot.content !== null && (
        <div className="mt-3 rounded border border-indigo-200 bg-indigo-50/50 p-3">
          <p className="text-sm text-gray-700">
            Edit your accepted <span className="font-medium">{kind}</span>. Saving writes a{" "}
            <span className="font-medium">new</span> version — {kind} v{snapshot.versionNumber}{" "}
            stays exactly as it is.
          </p>
          <div className="mt-3 space-y-3">
            {fields.map((field) => (
              <div key={field.key}>
                <label
                  htmlFor={`output-field-${stageType}-${field.key}`}
                  className="block text-sm font-medium text-gray-700"
                >
                  {field.label}
                  {field.kind === "json" && (
                    <span className="ml-1 font-normal text-gray-500">(JSON — structure as saved)</span>
                  )}
                </label>
                <textarea
                  id={`output-field-${stageType}-${field.key}`}
                  rows={field.kind === "json" ? 6 : 2}
                  value={values[field.key] ?? field.seed}
                  onChange={(event) =>
                    setValues((currentValues) => ({ ...currentValues, [field.key]: event.target.value }))
                  }
                  disabled={saveStatus === "saving"}
                  aria-invalid={Boolean(fieldErrors[field.key])}
                  aria-describedby={fieldErrors[field.key] ? `output-field-${field.key}-error` : undefined}
                  className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                />
                {fieldErrors[field.key] && (
                  <p id={`output-field-${field.key}-error`} role="alert" className="mt-1 text-xs text-red-700">
                    {fieldErrors[field.key]}
                  </p>
                )}
              </div>
            ))}
            <div>
              <label htmlFor="output-change-summary" className="block text-sm font-medium text-gray-700">
                What changed? <span className="font-normal text-gray-500">(optional — stored with the new version)</span>
              </label>
              <input
                id="output-change-summary"
                type="text"
                value={changeSummary}
                onChange={(event) => setChangeSummary(event.target.value)}
                placeholder="e.g. Expanded tone and viewpoint; tightened theme."
                disabled={saveStatus === "saving"}
                className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!dirty || saveStatus === "saving"}
              aria-label={`Save ${kind} edit as a new version`}
              className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
            >
              {saveStatus === "saving" ? "Saving…" : `Save as new ${kind} version`}
            </button>
            <button
              type="button"
              onClick={() => setMode("default")}
              disabled={saveStatus === "saving"}
              className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
            >
              Cancel — discard my edits
            </button>
            {!dirty && <span className="text-xs text-gray-500">Nothing to save yet — change a field or add a note.</span>}
          </div>
          {saveStatus === "error" && (
            <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
              Failed to save: {failure} {kind} v{snapshot.versionNumber} is untouched.
            </p>
          )}
        </div>
      )}

      {/* History state — version list, read-only view, diff vs current, restore. */}
      {mode === "history" && (
        <div className="mt-3 rounded border border-gray-200 bg-gray-50 p-3">
          <h4 className="text-sm font-semibold text-gray-800">{kind} version history</h4>
          {historyLoading && <p role="status" className="mt-1 text-xs text-gray-500">Loading versions…</p>}
          {historyError && (
            <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
              {historyError}
              <button
                type="button"
                onClick={() => void refreshHistory()}
                className="ml-2 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Retry
              </button>
            </p>
          )}
          {versions !== null && versions.length === 0 && !historyLoading && (
            <p className="mt-1 text-xs text-gray-500">No stored versions were reported for this artifact.</p>
          )}
          {versions && versions.length > 0 && (
            <>
              <ul className="mt-2 space-y-1">
                {versions.map((version) => {
                  const meta = describeVersionRow(version);
                  const isCurrent = version.version_number === snapshot.versionNumber;
                  const isSelected = version.version_number === selectedVersion;
                  return (
                    <li key={version.version_number}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedVersion(version.version_number);
                          setBaseVersion(snapshot.versionNumber);
                          setRestoreFailure(null);
                        }}
                        aria-pressed={isSelected}
                        aria-label={`View ${kind} ${meta.label} — saved by ${meta.originLabel}, ${meta.timestampLabel}, ${meta.summaryLabel}${isCurrent ? " (current)" : ""}`}
                        className={`w-full rounded border px-3 py-2 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                          isSelected ? "border-indigo-600 bg-white" : "border-gray-200 bg-white/70 hover:bg-white"
                        }`}
                      >
                        <span className="font-medium">{meta.label}</span>
                        {isCurrent && <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium">current</span>}
                        <span className="ml-2 text-xs text-gray-600">
                          {meta.originLabel} · {meta.timestampLabel} · {meta.summaryLabel}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              {selected && (
                <div className="mt-3 rounded border border-gray-200 bg-white p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <h5 className="text-sm font-semibold">Version v{selected.version_number} — read-only</h5>
                    {selected.version_number !== snapshot.versionNumber && (
                      <button
                        type="button"
                        onClick={() => void handleRestore()}
                        disabled={restoring}
                        aria-label={`Restore version v${selected.version_number} as a new ${kind} version`}
                        className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
                      >
                        {restoring ? "Restoring…" : "Restore this version"}
                      </button>
                    )}
                  </div>
                  {restoring && <p role="status" className="mt-1 text-xs text-gray-500">Restoring creates a new version…</p>}
                  {restoreFailure && (
                    <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
                      {restoreFailure}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-gray-500">
                    Saved by {describeVersionRow(selected).originLabel} ·{" "}
                    {describeVersionRow(selected).timestampLabel} ·{" "}
                    {describeVersionRow(selected).summaryLabel}
                  </p>
                  {typeof selected.content === "string" ? (
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-50 p-2 text-xs text-gray-800">
                      {formatVersionContentForDisplay(selected.content)}
                    </pre>
                  ) : (
                    <p className="mt-2 text-xs text-gray-500">
                      This backend build does not return the stored content for this version, so it
                      cannot be shown or diffed here.
                    </p>
                  )}

                  <div className="mt-3">
                    <label htmlFor={`diff-base-${stageType}`} className="block text-xs font-medium text-gray-600">
                      Compare against
                    </label>
                    <select
                      id={`diff-base-${stageType}`}
                      value={base?.version_number ?? snapshot.versionNumber}
                      onChange={(event) => setBaseVersion(Number(event.target.value))}
                      className="mt-1 rounded border border-gray-300 bg-white px-2 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                    >
                      {versions.map((version) => (
                        <option key={version.version_number} value={version.version_number}>
                          v{version.version_number}
                          {version.version_number === snapshot.versionNumber ? " (current)" : ""}
                        </option>
                      ))}
                    </select>
                    {diff ? (
                      <ul aria-label={`Diff from v${base?.version_number} to v${selected.version_number}`} className="mt-2 space-y-0.5">
                        {diff.map((line, index) => (
                          <li
                            key={index}
                            className={`whitespace-pre-wrap break-words rounded px-2 py-0.5 font-mono text-xs ${
                              line.type === "add"
                                ? "bg-green-50 text-green-900"
                                : line.type === "del"
                                  ? "bg-red-50 text-red-900"
                                  : "text-gray-600"
                            }`}
                          >
                            <span aria-hidden="true">{line.type === "add" ? "+ " : line.type === "del" ? "− " : "  "}</span>
                            {line.type !== "same" && (
                              <span className="sr-only">{line.type === "add" ? "Added: " : "Removed: "}</span>
                            )}
                            {line.text}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 text-xs text-gray-500">
                        A diff needs stored content on both sides — this server build does not
                        return it yet.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
