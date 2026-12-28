"use client";

import { useMemo, useState } from "react";
import { normalizeDraftingOptions, stringifyRunMetadata, type DraftingResult } from "@/lib/api";

/**
 * Drafting Partner result renderer for the generic `StageAgentPanel`
 * (DESIGN_SPEC §3.10, UI-ADR-2).
 *
 * The Drafting workbench shell (mode / instruction / selected text / submit +
 * poll / status strip / approve) now lives in `StageAgentPanel`, driven by the
 * stage→agent mapping served from `GET /api/novels/{id}/stages`. This module
 * keeps the established drafting behavior as a per-agent renderer: prose
 * candidates normalized via `normalizeDraftingOptions`, each individually
 * inserted into (or discarded from) the author's local manuscript draft.
 *
 * Writer-controlled: AI text is always a candidate and never touches the
 * manuscript without an explicit "Insert" action (REQ-008, REQ-033).
 */

/** A candidate returned by the agent, kept until the author discards it. */
interface Candidate {
  id: string;
  index: number;
  text: string;
  wordCount: number;
}

interface RunMetadata {
  pov: string | null;
  tense: string | null;
  lengthCheck: string | null;
  notes: string | null;
  flags: string | null;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function DraftingResults({
  runId,
  result,
}: {
  runId: string;
  result: Record<string, unknown> | null;
}) {
  const options = useMemo(() => normalizeDraftingOptions(result), [result]);
  const meta = useMemo<RunMetadata>(() => {
    const drafting = (result ?? {}) as DraftingResult;
    return {
      pov: stringifyRunMetadata(drafting.pov_used),
      tense: stringifyRunMetadata(drafting.tense_used),
      lengthCheck: stringifyRunMetadata(drafting.length_check),
      notes: stringifyRunMetadata(drafting.notes),
      flags: stringifyRunMetadata(drafting.flags),
    };
  }, [result]);

  const [discarded, setDiscarded] = useState<ReadonlySet<string>>(new Set());
  const [manuscript, setManuscript] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const candidates: Candidate[] = options
    .map((option, index) => ({
      id: `${runId}-${index}`,
      index: index + 1,
      text: option.text,
      wordCount: option.word_count ?? countWords(option.text),
    }))
    .filter((candidate) => !discarded.has(candidate.id));
  const dismissedCount = options.length - candidates.length;

  function handleInsert(candidate: Candidate) {
    setManuscript((prev) =>
      prev.trim() ? `${prev.replace(/\s+$/, "")}\n\n${candidate.text}` : candidate.text
    );
    setNotice(
      `Candidate ${candidate.index} inserted into your manuscript draft below. ` +
        "It stays there for you to edit — nothing is saved to the server."
    );
  }

  function handleDiscard(candidate: Candidate) {
    setDiscarded((prev) => {
      const next = new Set(prev);
      next.add(candidate.id);
      return next;
    });
    setNotice(`Candidate ${candidate.index} discarded — nothing was added to your manuscript.`);
  }

  function restoreDismissed() {
    setDiscarded(new Set());
    setNotice("Restored all discarded candidates for this run.");
  }

  if (options.length === 0) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The drafting run finished but returned no candidate text. Try a more specific
        instruction or another mode.
      </p>
    );
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-gray-800">Candidates ({candidates.length})</h3>
        {dismissedCount > 0 && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
            {dismissedCount} discarded
          </span>
        )}
        {dismissedCount > 0 && (
          <button
            type="button"
            onClick={restoreDismissed}
            className="rounded text-xs font-medium text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            Restore discarded
          </button>
        )}
      </div>
      <p aria-live="polite" className="contents">
        {notice && (
          <span className="mt-1 block text-sm text-gray-600">{notice}</span>
        )}
      </p>

      {(meta.notes || meta.flags) && (
        <div className="mt-1 space-y-0.5 text-xs text-gray-600">
          {meta.notes && (
            <p>
              <span className="font-medium text-gray-700">Notes:</span> {meta.notes}
            </p>
          )}
          {meta.flags && (
            <p>
              <span className="font-medium text-gray-700">Flags:</span> {meta.flags}
            </p>
          )}
        </div>
      )}

      <ul className="mt-2 space-y-3">
        {candidates.map((candidate) => (
          <li key={candidate.id} className="rounded border border-gray-200 bg-gray-50 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
              <span className="font-semibold text-gray-800">Candidate {candidate.index}</span>
              <span className="rounded-full bg-gray-200 px-2 py-0.5">
                {candidate.wordCount.toLocaleString()} words
              </span>
              {meta.pov && (
                <span className="rounded-full bg-gray-200 px-2 py-0.5">POV: {meta.pov}</span>
              )}
              {meta.tense && (
                <span className="rounded-full bg-gray-200 px-2 py-0.5">Tense: {meta.tense}</span>
              )}
              {meta.lengthCheck && (
                <span className="rounded-full bg-gray-200 px-2 py-0.5">
                  Length: {meta.lengthCheck}
                </span>
              )}
            </div>
            <p className="whitespace-pre-wrap font-serif text-sm leading-relaxed text-gray-800">
              {candidate.text}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleInsert(candidate)}
                aria-label={`Insert candidate ${candidate.index} into manuscript draft`}
                className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Insert
              </button>
              <button
                type="button"
                onClick={() => handleDiscard(candidate)}
                aria-label={`Discard candidate ${candidate.index} without inserting`}
                className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Discard
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="mt-5 border-t border-gray-100 pt-4">
        <label
          htmlFor={`${runId}-drafting-manuscript`}
          className="block text-sm font-medium text-gray-700"
        >
          Manuscript draft
        </label>
        <p id={`${runId}-drafting-manuscript-help`} className="mt-0.5 text-xs text-gray-500">
          Inserted candidates land here. This draft belongs to you — edit or clear it freely. It
          is kept on this page only and is not saved to the server yet.
        </p>
        <textarea
          id={`${runId}-drafting-manuscript`}
          aria-describedby={`${runId}-drafting-manuscript-help`}
          rows={8}
          placeholder="Your manuscript draft…"
          value={manuscript}
          onChange={(event) => setManuscript(event.target.value)}
          className="mt-2 w-full rounded border border-gray-300 px-3 py-2 font-serif text-sm leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        />
        <p className="mt-1 text-xs text-gray-500">
          {countWords(manuscript).toLocaleString()} words in your draft
        </p>
      </div>
    </div>
  );
}

/**
 * @deprecated The standalone Drafting workbench was generalized into
 * `StageAgentPanel` (DESIGN_SPEC §3.10, UI-ADR-2). The novel page still
 * mounts this component, so the default export remains as a no-op shim;
 * the Drafting Partner UI is rendered by `DraftingResults` inside the
 * stage agent panel for whichever stage the mapping serves that agent on.
 */
export default function DraftingPanel(props: { novelId?: number }): null {
  void props;
  return null;
}
