"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import { approveStage, getStages, type Stage, type StageStatus } from "@/lib/api";

/**
 * Story Studio stage rail: shows the 8 workflow stages in pipeline order
 * with their status (locked / in progress / needs review / approved) and an
 * Approve action for stages awaiting approval. Backed by
 * `GET /api/novels/{id}/stages` and `POST /api/novels/{id}/stages/{type}/approve`.
 */

const STAGE_LABELS: Record<string, string> = {
  creative_brief: "Creative Brief",
  world_and_cast: "World and Cast",
  story_design: "Story Design",
  draft: "Draft",
  structural_review: "Structural Review",
  editorial_passes: "Editorial Passes",
  publication_preparation: "Publication Preparation",
  final_checks: "Final Checks",
};

const STATUS_LABELS: Record<StageStatus, string> = {
  locked: "Locked",
  in_progress: "In progress",
  needs_review: "Needs review",
  approved: "Approved",
};

// Status pill + step-marker styles. Text labels accompany every color so the
// state is never conveyed by color alone (WCAG 1.4.1); pill colors meet AA
// contrast for the text sizes used here.
const STATUS_BADGE_STYLES: Record<StageStatus, string> = {
  locked: "bg-gray-100 text-gray-600",
  in_progress: "bg-blue-100 text-blue-800",
  needs_review: "bg-amber-100 text-amber-800",
  approved: "bg-green-100 text-green-800",
};

const STATUS_MARKER_STYLES: Record<StageStatus, string> = {
  locked: "border-gray-300 bg-white text-gray-500",
  in_progress: "border-blue-500 bg-blue-50 text-blue-800",
  needs_review: "border-amber-500 bg-amber-50 text-amber-800",
  approved: "border-green-600 bg-green-600 text-white",
};

/** Stages the user is allowed to approve from the UI. */
const APPROVABLE_STATUSES: StageStatus[] = ["in_progress", "needs_review"];

function statusStyle(status: string): { badge: string; marker: string; label: string } {
  const key = (Object.keys(STATUS_LABELS) as StageStatus[]).includes(status as StageStatus)
    ? (status as StageStatus)
    : "locked";
  return { badge: STATUS_BADGE_STYLES[key], marker: STATUS_MARKER_STYLES[key], label: STATUS_LABELS[key] };
}

function stageLabel(stage: Stage): string {
  return STAGE_LABELS[stage.stage_type] ?? stage.stage_type;
}

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

export default function StageRail({ novelId }: { novelId: number }) {
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approving, setApproving] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const token = await getAccessToken();
      const data = await getStages(novelId, token);
      // Backend already orders by position; sort defensively in case it changes.
      setStages([...data].sort((a, b) => a.position - b.position));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workflow stages.");
    } finally {
      setLoading(false);
    }
  }, [novelId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleApprove(stage: Stage) {
    const label = stageLabel(stage);
    setApproving(stage.stage_type);
    setError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      await approveStage(novelId, stage.stage_type, token);
      await refresh();
      setNotice(`${label} approved.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to approve ${label}.`);
    } finally {
      setApproving(null);
    }
  }

  return (
    <section className="rounded border border-gray-200 p-4" aria-labelledby="stage-rail-heading">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 id="stage-rail-heading" className="text-lg font-semibold">
          Story Studio
        </h2>
        {!loading && !error && (
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={approving !== null}
            className="rounded text-xs font-medium text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
          >
            Refresh
          </button>
        )}
      </div>

      {/* Screen-reader announcements for approvals and errors. */}
      <div aria-live="polite" className="contents">
        {notice && <p className="mb-2 text-sm text-green-700">{notice}</p>}
        {error && (
          <p className="mb-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
      </div>

      {loading && <p className="text-sm text-gray-500">Loading workflow stages…</p>}

      {!loading && !error && stages !== null && stages.length === 0 && (
        <p className="text-sm text-gray-500">No workflow stages yet.</p>
      )}

      {!loading && stages !== null && stages.length > 0 && (
        <ol className="space-y-1">
          {stages.map((stage) => {
            const style = statusStyle(stage.status);
            const canApprove = APPROVABLE_STATUSES.includes(stage.status);
            const isApproving = approving === stage.stage_type;
            return (
              <li
                key={stage.stage_type}
                className="flex items-center gap-3 rounded px-2 py-1.5"
              >
                <span
                  aria-hidden="true"
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${style.marker}`}
                >
                  {stage.status === "approved" ? "✓" : stage.position + 1}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-800">
                  {stageLabel(stage)}
                </span>
                {stage.status === "approved" && stage.approved_version_id !== null && (
                  <span className="shrink-0 text-xs text-gray-500">
                    v{stage.approved_version_id}
                  </span>
                )}
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${style.badge}`}
                >
                  {style.label}
                </span>
                {canApprove && (
                  <button
                    type="button"
                    onClick={() => void handleApprove(stage)}
                    disabled={approving !== null}
                    aria-label={`Approve ${stageLabel(stage)}`}
                    className="shrink-0 rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
                  >
                    {isApproving ? "Approving…" : "Approve"}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
