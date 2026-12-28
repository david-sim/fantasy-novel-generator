"use client";

import { useMemo, useState } from "react";
import {
  modePresentation,
  normalizeStoryEditorFindings,
  type StoryEditorFindings,
  type StoryEditorIssue,
  type StoryEditorSuggestion,
} from "@/lib/api";

/**
 * Story Editor findings renderer for the generic `StageAgentPanel`
 * (DESIGN_SPEC §3.10, UI-ADR-2).
 *
 * The Review & Editorial shell (mode / instruction / selected text / submit +
 * poll / status strip / approve) now lives in `StageAgentPanel`, driven by the
 * stage→agent mapping served from `GET /api/novels/{id}/stages`, so the same
 * renderer covers both `structural_review` and `editorial_passes` with the
 * modes that stage offers (REQ-035). This module keeps the established
 * findings behavior: issue cards, text-level suggestion rows, triage
 * dismissal/restore, and queries/strengths/unverifiable notes.
 *
 * Writer-controlled: the panel only reports. There is no apply action — no
 * finding, suggestion or style-sheet change reaches the manuscript, chapters
 * or artifacts (REQ-033). A major story issue found during line editing is a
 * finding to act on in Structural Review, never a silent fix (REQ-015).
 */

/** Neutral pill for severity / priority / category — always paired with text. */
function LevelPill({ label }: { label: string }) {
  return (
    <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium text-gray-800">{label}</span>
  );
}

function IssueCard({
  item,
  onDismiss,
}: {
  item: StoryEditorIssue;
  onDismiss: (item: StoryEditorIssue) => void;
}) {
  return (
    <li className="rounded border border-gray-200 bg-gray-50 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        <span className="font-semibold text-gray-900">{item.title}</span>
        {item.levelLabel && <LevelPill label={item.levelLabel} />}
      </div>
      {item.body && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{item.body}</p>
      )}
      {item.evidence && (
        <p className="mt-2 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Evidence:</span> {item.evidence}
        </p>
      )}
      {item.artifacts && (
        <p className="mt-1 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Affected:</span> {item.artifacts}
        </p>
      )}
      {item.fix && (
        <p className="mt-2 rounded border-l-2 border-indigo-300 bg-white px-2 py-1 text-xs leading-relaxed text-gray-700">
          <span className="font-medium text-gray-800">Suggested fix:</span> {item.fix}
        </p>
      )}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => onDismiss(item)}
          aria-label={`Dismiss finding: ${item.title}`}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          Dismiss
        </button>
      </div>
    </li>
  );
}

function SuggestionRow({
  item,
  groupHeading,
  onDismiss,
}: {
  item: StoryEditorSuggestion;
  groupHeading: string;
  onDismiss: (item: StoryEditorSuggestion) => void;
}) {
  const dismissLabel = item.location
    ? `Dismiss ${groupHeading} suggestion at ${item.location}`
    : `Dismiss ${groupHeading} suggestion: ${item.after ?? item.before ?? item.detail ?? "untitled"}`;
  return (
    <li className="p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        <span className="font-medium text-gray-800">
          {item.location ? `Location: ${item.location}` : "Suggestion"}
        </span>
        {item.category && <LevelPill label={`Category: ${item.category}`} />}
      </div>
      {(item.before || item.after) && (
        <div className="mt-2 space-y-1 text-sm">
          {item.before && (
            <p className="whitespace-pre-wrap font-serif leading-relaxed text-gray-700">
              <span className="font-sans text-xs font-medium uppercase tracking-wide text-gray-500">
                {item.beforeLabel}
              </span>
              <br />
              {item.before}
            </p>
          )}
          {item.before && item.after && (
            <p aria-hidden="true" className="text-xs text-gray-500">
              ↓
            </p>
          )}
          {item.after && (
            <p className="whitespace-pre-wrap font-serif leading-relaxed text-gray-900">
              <span className="font-sans text-xs font-medium uppercase tracking-wide text-gray-500">
                {item.afterLabel}
              </span>
              <br />
              {item.after}
            </p>
          )}
        </div>
      )}
      {item.detail && (
        <p className="mt-2 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Why:</span> {item.detail}
        </p>
      )}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => onDismiss(item)}
          aria-label={dismissLabel}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          Dismiss
        </button>
      </div>
    </li>
  );
}

export function StoryEditorResults({
  runId,
  mode,
  result,
}: {
  runId: string;
  mode: string | null;
  result: Record<string, unknown> | null;
}) {
  const findings: StoryEditorFindings = useMemo(
    () => normalizeStoryEditorFindings(runId, result),
    [runId, result]
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  function dismissItem(id: string, label: string) {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setNotice(`Dismissed "${label}" from your list. Nothing was changed in your manuscript.`);
  }

  function restoreAll() {
    setDismissed(new Set());
    setNotice("Restored all dismissed findings for this review.");
  }

  const dismissIssue = (item: StoryEditorIssue) => dismissItem(item.id, item.title);
  const dismissSuggestion = (item: StoryEditorSuggestion) =>
    dismissItem(item.id, item.location ?? item.after ?? item.detail ?? "suggestion");

  const visibleIssueGroups = findings.issueGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => !dismissed.has(item.id)) }))
    .filter((group) => group.items.length > 0);
  const visibleSuggestionGroups = findings.suggestionGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => !dismissed.has(item.id)) }))
    .filter((group) => group.items.length > 0);
  const visibleCount =
    visibleIssueGroups.reduce((sum, group) => sum + group.items.length, 0) +
    visibleSuggestionGroups.reduce((sum, group) => sum + group.items.length, 0);
  const dismissedCount = findings.total - visibleCount;

  const noteSections = [
    { heading: "Queries for you", items: findings.queries },
    { heading: "Strengths", items: findings.strengths },
    { heading: "Could not verify", items: findings.unverifiable },
  ].filter((section) => section.items.length > 0);
  const notesCount = noteSections.reduce((sum, section) => sum + section.items.length, 0);

  const runLabel = mode ? modePresentation(mode).short : "Review";
  const hasFindings = findings.total > 0;

  if (!hasFindings) {
    return (
      <div className="mt-4">
        <p className="text-sm text-gray-500">
          {runLabel} pass returned no findings
          {notesCount > 0 ? " — see the notes below." : ". Try another mode or a narrower instruction."}
        </p>
        <NotesSection runId={runId} noteSections={noteSections} />
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
        <h3 className="font-semibold text-gray-800">{runLabel} review</h3>
        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">
          Showing {visibleCount} of {findings.total}
        </span>
        {dismissedCount > 0 && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">
            {dismissedCount} dismissed
          </span>
        )}
        {dismissedCount > 0 && (
          <button
            type="button"
            onClick={restoreAll}
            className="rounded text-xs font-medium text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            Restore dismissed
          </button>
        )}
      </div>
      <p aria-live="polite" className="contents">
        {notice && <span className="mt-1 block text-sm text-gray-600">{notice}</span>}
      </p>

      <p className="mt-1 text-xs text-gray-500">
        Findings are read-only. A major story issue raised during line &amp; copy work belongs to a
        Structural Review pass — apply any change yourself in the Draft stage or your chapter text.
      </p>

      {visibleCount === 0 && (
        <p className="mt-2 text-sm text-gray-500">
          All {findings.total} findings are dismissed for this run. Nothing was applied to your
          manuscript.
        </p>
      )}

      {visibleIssueGroups.map((group) => (
        <div key={group.heading} className="mt-4">
          <h4 className="text-sm font-semibold text-gray-800">
            {group.heading} ({group.items.length})
          </h4>
          <ul className="mt-2 space-y-3">
            {group.items.map((item) => (
              <IssueCard key={item.id} item={item} onDismiss={dismissIssue} />
            ))}
          </ul>
        </div>
      ))}

      {visibleSuggestionGroups.map((group) => (
        <div key={group.heading} className="mt-4">
          <h4 className="text-sm font-semibold text-gray-800">
            {group.heading} ({group.items.length})
          </h4>
          <ul className="mt-2 divide-y divide-gray-200 rounded border border-gray-200 bg-white">
            {group.items.map((item) => (
              <SuggestionRow
                key={item.id}
                item={item}
                groupHeading={group.heading}
                onDismiss={dismissSuggestion}
              />
            ))}
          </ul>
        </div>
      ))}

      <NotesSection runId={runId} noteSections={noteSections} />
    </div>
  );
}

function NotesSection({
  runId,
  noteSections,
}: {
  runId: string;
  noteSections: { heading: string; items: string[] }[];
}) {
  if (noteSections.length === 0) return null;
  return (
    <div className="mt-5 border-t border-gray-100 pt-4">
      <h4 className="text-sm font-semibold text-gray-800">Additional notes</h4>
      <div className="mt-2 space-y-3">
        {noteSections.map((section) => (
          <div key={section.heading}>
            <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
              {section.heading}
            </p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-xs leading-relaxed text-gray-700">
              {section.items.map((note, index) => (
                <li key={`${runId}-${section.heading}-${index}`}>{note}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * @deprecated The standalone Review & Editorial workbench was generalized
 * into `StageAgentPanel` (DESIGN_SPEC §3.10, UI-ADR-2). The novel page still
 * mounts this component, so the default export remains as a no-op shim;
 * Story Editor findings are rendered by `StoryEditorResults` inside the
 * stage agent panel at whichever stages the mapping binds the agent to.
 */
export default function ReviewPanel(props: { novelId?: number }): null {
  void props;
  return null;
}
