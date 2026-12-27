"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  createAgentRun,
  getAgentRun,
  normalizeDraftingOptions,
  stringifyRunMetadata,
  type AgentRunStatus,
  type DraftingResult,
} from "@/lib/api";

const POLL_INTERVAL_MS = 2500;
const AGENT_ID = "drafting_partner";

/** Drafting Partner modes offered by the backend (prompts.json mode_prompts). */
const MODES = [
  { value: "brainstorm", label: "Brainstorm — ideas and directions" },
  { value: "continue", label: "Continue — pick up from the selected text" },
  { value: "draft", label: "Draft — write a scene from the brief" },
  { value: "rewrite", label: "Rewrite — rework the selected text" },
] as const;

type DraftingMode = (typeof MODES)[number]["value"];

const STATUS_LABELS: Record<AgentRunStatus, string> = {
  queued: "Queued",
  running: "Drafting…",
  succeeded: "Complete",
  failed: "Failed",
};

/** A candidate returned by the agent, kept until the author discards it. */
interface Candidate {
  id: string;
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

/**
 * Drafting workbench: the author writes an instruction (optionally with a
 * text selection), requests Drafting Partner candidates via
 * `POST /api/novels/{id}/agent-runs` + polling, then explicitly inserts a
 * candidate into their own manuscript draft or discards it. Writer-controlled:
 * AI text is always a candidate and never touches the manuscript without an
 * explicit "Insert" action.
 */
export default function DraftingPanel({ novelId }: { novelId: number }) {
  const [mode, setMode] = useState<DraftingMode>("continue");
  const [instruction, setInstruction] = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [manuscript, setManuscript] = useState("");
  const [runStatus, setRunStatus] = useState<AgentRunStatus | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [meta, setMeta] = useState<RunMetadata | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  const busy = submitting || runStatus === "queued" || runStatus === "running";

  function applySuccess(runId: string, result: Record<string, unknown> | null) {
    const options = normalizeDraftingOptions(result);
    setCandidates(
      options.map((option, index) => ({
        id: `${runId}-${index}`,
        text: option.text,
        wordCount: option.word_count ?? countWords(option.text),
      }))
    );
    const drafting = (result ?? {}) as DraftingResult;
    setMeta({
      pov: stringifyRunMetadata(drafting.pov_used),
      tense: stringifyRunMetadata(drafting.tense_used),
      lengthCheck: stringifyRunMetadata(drafting.length_check),
      notes: stringifyRunMetadata(drafting.notes),
      flags: stringifyRunMetadata(drafting.flags),
    });
    setNotice(
      options.length > 0
        ? `${options.length} candidate${options.length === 1 ? "" : "s"} ready. Nothing is added to your manuscript until you choose Insert.`
        : "The drafting run finished but returned no candidate text."
    );
  }

  async function pollOnce(runId: string) {
    try {
      const token = await getAccessToken();
      const run = await getAgentRun(runId, token);
      setRunStatus(run.status);
      if (run.status === "succeeded") {
        stopPolling();
        applySuccess(runId, run.result);
      } else if (run.status === "failed") {
        stopPolling();
        setCandidates([]);
        setError(run.error_message ?? "The drafting run failed.");
      }
    } catch (err) {
      stopPolling();
      setRunStatus(null);
      setError(err instanceof Error ? err.message : "Failed to fetch agent run status.");
    }
  }

  async function handleDraft() {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      const run = await createAgentRun(
        novelId,
        {
          agent_id: AGENT_ID,
          instruction: instruction.trim(),
          mode,
          selected_text: selectedText.trim() ? selectedText : null,
        },
        token
      );
      setCandidates([]);
      setMeta(null);
      setRunStatus(run.status === "running" ? "running" : "queued");
      pollRef.current = setInterval(() => {
        void pollOnce(run.run_id);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      setRunStatus(null);
      setError(err instanceof Error ? err.message : "Failed to start drafting run.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleInsert(candidate: Candidate, index: number) {
    setManuscript((prev) =>
      prev.trim() ? `${prev.replace(/\s+$/, "")}\n\n${candidate.text}` : candidate.text
    );
    setNotice(
      `Candidate ${index + 1} inserted into your manuscript draft below. ` +
        "It stays there for you to edit — nothing is saved to the server."
    );
  }

  function handleDiscard(candidate: Candidate, index: number) {
    setCandidates((prev) => prev.filter((item) => item.id !== candidate.id));
    setNotice(`Candidate ${index + 1} discarded — nothing was added to your manuscript.`);
  }

  return (
    <section className="rounded border border-gray-200 p-4" aria-labelledby="drafting-heading">
      <h2 id="drafting-heading" className="text-lg font-semibold">
        Drafting
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        Ask the Drafting Partner for candidate prose. Candidates never reach your manuscript on
        their own — you choose Insert or Discard for each one.
      </p>

      {/* Live announcements: run status changes, notices and errors. */}
      <div aria-live="polite" className="contents">
        {runStatus && (
          <p className="mt-2 text-sm text-gray-600">
            Run status: <span className="font-medium">{STATUS_LABELS[runStatus]}</span>
            {busy && <span aria-hidden="true"> ⏳</span>}
          </p>
        )}
        {notice && (
          <p className="mt-2 rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p>
        )}
        {error && (
          <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
      </div>

      <div className="mt-3 space-y-3">
        <div>
          <label htmlFor="drafting-mode" className="block text-sm font-medium text-gray-700">
            Mode
          </label>
          <select
            id="drafting-mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as DraftingMode)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            {MODES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="drafting-instruction" className="block text-sm font-medium text-gray-700">
            What should the Drafting Partner do?
          </label>
          <textarea
            id="drafting-instruction"
            rows={3}
            placeholder="e.g. Write the moment Mara first sees the frozen dragon, tense and quiet…"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
        </div>

        <div>
          <label htmlFor="drafting-selection" className="block text-sm font-medium text-gray-700">
            Selected text{" "}
            <span className="font-normal text-gray-500">
              (optional — paste the passage to continue or rewrite)
            </span>
          </label>
          <textarea
            id="drafting-selection"
            rows={4}
            placeholder="Paste the passage the candidate should build on…"
            value={selectedText}
            onChange={(event) => setSelectedText(event.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
        </div>

        <button
          type="button"
          onClick={() => void handleDraft()}
          disabled={busy || !instruction.trim()}
          className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
        >
          {busy ? "Drafting…" : "Draft with AI"}
        </button>
        {!instruction.trim() && !busy && (
          <p className="text-xs text-gray-500">Write an instruction to enable the draft request.</p>
        )}
      </div>

      {candidates.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-semibold text-gray-800">
            Candidates ({candidates.length})
          </h3>
          {(meta?.notes || meta?.flags) && (
            <div className="mt-1 space-y-0.5 text-xs text-gray-600">
              {meta?.notes && (
                <p>
                  <span className="font-medium text-gray-700">Notes:</span> {meta.notes}
                </p>
              )}
              {meta?.flags && (
                <p>
                  <span className="font-medium text-gray-700">Flags:</span> {meta.flags}
                </p>
              )}
            </div>
          )}
          <ul className="mt-2 space-y-3">
            {candidates.map((candidate, index) => (
              <li key={candidate.id} className="rounded border border-gray-200 bg-gray-50 p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
                  <span className="font-semibold text-gray-800">Candidate {index + 1}</span>
                  <span className="rounded-full bg-gray-200 px-2 py-0.5">
                    {candidate.wordCount.toLocaleString()} words
                  </span>
                  {meta?.pov && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5">POV: {meta.pov}</span>
                  )}
                  {meta?.tense && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5">
                      Tense: {meta.tense}
                    </span>
                  )}
                  {meta?.lengthCheck && (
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
                    onClick={() => handleInsert(candidate, index)}
                    aria-label={`Insert candidate ${index + 1} into manuscript draft`}
                    className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    Insert
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDiscard(candidate, index)}
                    aria-label={`Discard candidate ${index + 1} without inserting`}
                    className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    Discard
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-5 border-t border-gray-100 pt-4">
        <label htmlFor="drafting-manuscript" className="block text-sm font-medium text-gray-700">
          Manuscript draft
        </label>
        <p id="drafting-manuscript-help" className="mt-0.5 text-xs text-gray-500">
          Inserted candidates land here. This draft belongs to you — edit or clear it freely. It
          is kept on this page only and is not saved to the server yet.
        </p>
        <textarea
          id="drafting-manuscript"
          aria-describedby="drafting-manuscript-help"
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
    </section>
  );
}
