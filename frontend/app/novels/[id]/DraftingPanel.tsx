"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  normalizeDraftingOptions,
  stringifyRunMetadata,
  updateChapter,
  type ChapterOut,
  type DraftingResult,
} from "@/lib/api";

/**
 * Drafting Partner result renderer for the generic `StageAgentPanel`
 * (DESIGN_SPEC §3.10/§3.15, UI-ADR-2/9).
 *
 * The Drafting workbench shell (mode / instruction / selected text / submit +
 * poll / status strip / approve) now lives in `StageAgentPanel`, driven by the
 * stage→agent mapping served from `GET /api/novels/{id}/stages`. This module
 * keeps the established drafting behavior as a per-agent renderer: prose
 * candidates normalized via `normalizeDraftingOptions`, each individually
 * inserted into (or discarded from) the manuscript surface.
 *
 * With a chapter slot selected (draft stage workbench), **Insert persists to
 * that chapter** via `PATCH /api/novels/{id}/chapters/{chapter_id}` and the
 * surface shows the server-acknowledged `saving/saved/error` state — fixing
 * the old local-only insert (§3.15, REQ-012/041). Only the selected chapter
 * changes; other slots stay untouched.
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

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

export function DraftingResults({
  runId,
  result,
  novelId,
  chapter = null,
  onSaved,
}: {
  runId: string;
  result: Record<string, unknown> | null;
  novelId: number;
  /** The chapter slot this run targeted (§3.15). Null = no persist target. */
  chapter?: ChapterOut | null;
  /** Notify the shell that the chapter row changed server-side. */
  onSaved?: () => void;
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
  const [manuscript, setManuscript] = useState(chapter?.content ?? "");
  const [notice, setNotice] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedText, setLastSavedText] = useState(chapter?.content ?? "");

  // Switch target chapter: reload the manuscript surface from its server copy.
  // Only the id is a dependency — refreshing the surface on every content
  // update would clobber the author's in-progress edits after a save.
  const chapterId = chapter?.id ?? null;
  const chapterContentRef = useRef(chapter?.content ?? "");
  chapterContentRef.current = chapter?.content ?? "";
  useEffect(() => {
    const base = chapterContentRef.current;
    setManuscript(base);
    setLastSavedText(base);
    setSaveState("idle");
    setSaveError(null);
  }, [chapterId]);

  const candidates: Candidate[] = options
    .map((option, index) => ({
      id: `${runId}-${index}`,
      index: index + 1,
      text: option.text,
      wordCount: option.word_count ?? countWords(option.text),
    }))
    .filter((candidate) => !discarded.has(candidate.id));
  const dismissedCount = options.length - candidates.length;

  /** Persist `text` into the selected chapter via the chapters PATCH API. */
  async function persistToChapter(text: string) {
    if (!chapter) return;
    setSaveState("saving");
    setSaveError(null);
    try {
      const token = await getAccessToken();
      await updateChapter(novelId, chapter.id, { content: text }, token);
      setLastSavedText(text);
      setSaveState("saved");
      onSaved?.();
    } catch (err) {
      setSaveState("error");
      setSaveError(
        err instanceof Error ? err.message : "Failed to save the chapter on the server."
      );
    }
  }

  function handleInsert(candidate: Candidate) {
    const next = manuscript.trim()
      ? `${manuscript.replace(/\s+$/, "")}\n\n${candidate.text}`
      : candidate.text;
    setManuscript(next);
    if (chapter) {
      // Insert persists to the selected chapter (REQ-012/041).
      setNotice(
        `Candidate ${candidate.index} inserted into Chapter ${chapter.chapter_number} — saving on the server…`
      );
      void persistToChapter(next);
    } else {
      setNotice(
        `Candidate ${candidate.index} inserted into your manuscript draft below. ` +
          "Select or add a chapter slot in the Chapters panel so inserted prose saves to your novel."
      );
    }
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
                aria-label={
                  chapter
                    ? `Insert candidate ${candidate.index} into Chapter ${chapter.chapter_number} and save on the server`
                    : `Insert candidate ${candidate.index} into manuscript draft`
                }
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
          Manuscript —{" "}
          {chapter
            ? `Chapter ${chapter.chapter_number}${chapter.title ? `: ${chapter.title}` : ""}`
            : "draft (no chapter selected)"}
        </label>
        <p id={`${runId}-drafting-manuscript-help`} className="mt-0.5 text-xs text-gray-500">
          {chapter
            ? "Inserts save into this chapter on the server (PATCH chapters) and survive reload. Other chapters stay untouched — edit or clear freely, then Save to confirm manual edits."
            : "No chapter slot is targeted. Choose or add a chapter in the left panel so inserted prose saves to your novel; until then this draft is kept on the page."}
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
        <div aria-live="polite" className="mt-1 flex flex-wrap items-center gap-3 text-xs">
          <span className="text-gray-500">
            {countWords(manuscript).toLocaleString()} words in your draft
          </span>
          {chapter && saveState === "saving" && (
            <span className="text-gray-600">Saving to Chapter {chapter.chapter_number}…</span>
          )}
          {chapter && saveState === "saved" && manuscript === lastSavedText && (
            <span className="text-green-800">
              Saved on the server — Chapter {chapter.chapter_number} updated.
            </span>
          )}
          {chapter && saveState === "error" && (
            <span role="alert" className="text-red-700">
              {saveError ?? "Saving failed."} Your text is still here — retry below.
            </span>
          )}
          {chapter && manuscript !== lastSavedText && saveState !== "saving" && (
            <button
              type="button"
              onClick={() => void persistToChapter(manuscript)}
              className="rounded border border-indigo-600 bg-white px-3 py-1 font-medium text-indigo-700 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              {saveState === "error" ? "Retry save to chapter" : "Save to chapter"}
            </button>
          )}
        </div>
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
