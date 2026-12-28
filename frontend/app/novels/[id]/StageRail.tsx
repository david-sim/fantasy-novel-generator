"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  agentDisplayName,
  approveStage,
  getStages,
  type Stage,
} from "@/lib/api";
import StageAgentPanel, {
  APPROVABLE_STATUSES,
  stageLabel,
  stageStatusVisual,
} from "./StageAgentPanel";

/**
 * Story Studio stage rail (DESIGN_SPEC §2.2 / §3.10).
 *
 * Lists the 8 workflow stages in pipeline order from
 * `GET /api/novels/{id}/stages`, each with its status badge and the mapped
 * agent label served on the stage (`agent_id`) — the rail never derives the
 * agent itself (UI-ADR-1). Selecting a stage renders the generic
 * `StageAgentPanel` for it below the list.
 *
 * Actions on a stage row:
 * - Approve — shown only when the stage is `in_progress` or `needs_review`
 *   (REQ-032); also available from the panel.
 * - Locked stages show no run or approve affordance; selecting one renders
 *   the panel's explanation naming the prerequisite stage (REQ-034).
 * - Approved/earlier stages stay selectable — backward navigation is always
 *   open (REQ-007).
 */

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

/** Initial selection: the stage awaiting the author, else the first one. */
function pickInitialStage(stages: Stage[]): string | null {
  const inProgress = stages.find((s) => s.status === "in_progress");
  const needsReview = stages.find((s) => s.status === "needs_review");
  const open = stages.find((s) => s.status !== "approved" && s.status !== "locked");
  return (inProgress ?? needsReview ?? open ?? stages[0])?.stage_type ?? null;
}

export default function StageRail({ novelId }: { novelId: number }) {
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<Stage[] | null> => {
    setError(null);
    try {
      const token = await getAccessToken();
      const data = await getStages(novelId, token);
      // Backend already orders by position; sort defensively in case it changes.
      const ordered = [...data].sort((a, b) => a.position - b.position);
      setStages(ordered);
      return ordered;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workflow stages.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [novelId]);

  useEffect(() => {
    void refresh().then((ordered) => {
      if (ordered && ordered.length > 0) {
        setSelectedType((prev) => prev ?? pickInitialStage(ordered));
      }
    });
  }, [refresh]);

  async function handleApprove(stage: Stage) {
    const label = stageLabel(stage);
    setApproving(stage.stage_type);
    setError(null);
    setNotice(null);
    try {
      const token = await getAccessToken();
      await approveStage(novelId, stage.stage_type, token);
      const ordered = await refresh();
      const index = ordered?.findIndex((s) => s.stage_type === stage.stage_type) ?? -1;
      const successor = index >= 0 && ordered ? ordered[index + 1] : undefined;
      if (successor && successor.status !== "locked") {
        // Approval advances exactly one stage (REQ-032): follow the selection.
        setSelectedType(successor.stage_type);
        setNotice(`${label} approved. ${stageLabel(successor)} is now in progress.`);
      } else if (successor) {
        setNotice(`${label} approved.`);
      } else {
        setNotice(`${label} approved — all eight stages are complete.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to approve ${label}.`);
    } finally {
      setApproving(null);
    }
  }

  const selected = stages?.find((s) => s.stage_type === selectedType) ?? null;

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

      {/* Screen-reader announcements for approvals, selection and errors. */}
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
            const style = stageStatusVisual(stage.status);
            const canApprove = APPROVABLE_STATUSES.includes(stage.status);
            const isApproving = approving === stage.stage_type;
            const isSelected = stage.stage_type === selectedType;
            return (
              <li
                key={stage.stage_type}
                aria-current={isSelected ? "step" : undefined}
                className={`flex items-center gap-3 rounded px-2 py-1.5 ${
                  isSelected ? "bg-indigo-50" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${style.marker}`}
                >
                  {stage.status === "approved" ? "✓" : stage.position + 1}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedType(stage.stage_type)}
                  aria-pressed={isSelected}
                  className="min-w-0 flex-1 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  <span className="block truncate text-sm font-medium text-gray-800">
                    {stageLabel(stage)}
                  </span>
                  {/* Mapped agent label straight from the served stage object. */}
                  {typeof stage.agent_id === "string" ? (
                    <span className="block truncate text-xs text-gray-500">
                      Agent: {agentDisplayName(stage.agent_id)}
                      {stage.modes && stage.modes.length > 0
                        ? ` · ${stage.modes.length} modes`
                        : ""}
                    </span>
                  ) : stage.agent_id === null ? (
                    <span className="block truncate text-xs text-gray-500">
                      Author-only gate — no agent
                    </span>
                  ) : null}
                </button>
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
                {/* Approve only for in_progress / needs_review (REQ-032);
                    locked stages offer no run or approve action (REQ-034). */}
                {canApprove && (
                  <button
                    type="button"
                    onClick={() => void handleApprove(stage)}
                    disabled={approving !== null}
                    aria-label={`Approve ${stageLabel(stage)}`}
                    className="shrink-0 rounded border-2 border-emerald-600 bg-white px-3 py-0.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-50"
                  >
                    {isApproving ? "Approving…" : "Approve"}
                  </button>
                )}
                {stage.status === "locked" && (
                  <span className="shrink-0 text-xs text-gray-400" aria-hidden="true">
                    🔒
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {/* Stage-driven agent panel for the selected stage (DESIGN_SPEC §3.10).
          Keyed by stage so switching selection resets run state. */}
      {!loading && selected !== null && stages !== null && (
        <StageAgentPanel
          key={selected.stage_type}
          novelId={novelId}
          stage={selected}
          stages={stages}
          onStagesChanged={() => void refresh()}
        />
      )}
    </section>
  );
}
