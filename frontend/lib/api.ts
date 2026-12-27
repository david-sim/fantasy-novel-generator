export interface NovelSummary {
  id: number;
  title: string;
  genre?: string | null;
  tone?: string | null;
  synopsis?: string | null;
  chapter_count: number;
}

export interface ChapterOut {
  id: number;
  chapter_number: number;
  title?: string | null;
  content?: string | null;
  summary?: string | null;
}

export interface CharacterOut {
  id: number;
  name: string;
  role?: string | null;
  backstory?: string | null;
  arc_summary?: string | null;
}

export interface CreatureOut {
  id: number;
  name: string;
  species_type?: string | null;
  lore_description?: string | null;
}

export interface NovelDetail extends NovelSummary {
  chapters: ChapterOut[];
  characters: CharacterOut[];
  creatures: CreatureOut[];
}

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/**
 * Thin fetch wrapper for the FastAPI backend. Attaches the Supabase session
 * access token as a Bearer header so the API can authenticate the caller.
 * Safe to call from both server components (token from the server session)
 * and client components (token read client-side) — it only needs the token
 * string, not cookies.
 */
async function apiRequest<T>(
  path: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`API request to ${path} failed: ${res.status} ${res.statusText}`);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json() as Promise<T>;
}

function apiFetch<T>(path: string, accessToken: string): Promise<T> {
  return apiRequest<T>(path, accessToken);
}

function apiPost<T>(path: string, body: unknown, accessToken: string): Promise<T> {
  return apiRequest<T>(path, accessToken, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export interface NovelCreateInput {
  title: string;
  genre?: string;
  tone?: string;
  themes?: string;
  synopsis?: string;
}

export function listNovels(accessToken: string): Promise<NovelSummary[]> {
  return apiFetch<NovelSummary[]>("/api/novels", accessToken);
}

export function createNovel(
  input: NovelCreateInput,
  accessToken: string
): Promise<NovelSummary> {
  return apiPost<NovelSummary>("/api/novels", input, accessToken);
}

export function getNovel(novelId: number, accessToken: string): Promise<NovelDetail> {
  return apiFetch<NovelDetail>(`/api/novels/${novelId}`, accessToken);
}

/** Status lifecycle of a single agent run (backend `app/api/agent_runs.py`). */
export type AgentRunStatus = "queued" | "running" | "succeeded" | "failed";

/** Body accepted by `POST /api/novels/{id}/agent-runs`. */
export interface AgentRunCreateInput {
  agent_id: string;
  instruction: string;
  mode?: string | null;
  selected_text?: string | null;
}

/** 202 response of `POST /api/novels/{id}/agent-runs`. */
export interface AgentRunCreateResponse {
  run_id: string;
  status: string;
}

/** Payload of `GET /api/agent-runs/{run_id}`. */
export interface AgentRunStatusResponse {
  run_id: string;
  status: AgentRunStatus;
  agent_id: string;
  mode: string | null;
  /** Agent output object on success (shape varies per agent), else null. */
  result: Record<string, unknown> | null;
  error_message: string | null;
}

/**
 * Enqueue an async agent run for a novel (e.g. the drafting_partner agent).
 * Returns immediately with a run id — poll `getAgentRun` for completion.
 */
export function createAgentRun(
  novelId: number,
  body: AgentRunCreateInput,
  accessToken: string
): Promise<AgentRunCreateResponse> {
  return apiPost<AgentRunCreateResponse>(
    `/api/novels/${novelId}/agent-runs`,
    body,
    accessToken
  );
}

/** Poll one agent run's status and (once succeeded) its result payload. */
export function getAgentRun(
  runId: string,
  accessToken: string
): Promise<AgentRunStatusResponse> {
  return apiFetch<AgentRunStatusResponse>(
    `/api/agent-runs/${encodeURIComponent(runId)}`,
    accessToken
  );
}

/**
 * Documented drafting_partner output object living in
 * `AgentRunStatusResponse.result` on success (backend `prompts.json`
 * output_schema). Declared loosely on purpose: LLM output can deviate from
 * the schema (e.g. `options` arriving as plain `string[]` rather than
 * `{ text, word_count }[]`), so rendering must go through
 * `normalizeDraftingOptions` rather than trusting this shape.
 */
export interface DraftingResult {
  options?: (string | { text?: string; word_count?: number })[] | null;
  notes?: string | null;
  flags?: string[] | string | null;
  pov_used?: string | null;
  tense_used?: string | null;
  length_check?: string | number | Record<string, unknown> | null;
}

/** A single candidate text prepared for display in the Drafting workbench. */
export interface DraftingOption {
  text: string;
  /** Word count reported by the agent, or null when absent (count locally). */
  word_count: number | null;
}

function toDraftingOption(item: unknown): DraftingOption | null {
  let text: string | null = null;
  let wordCount: number | null = null;
  if (typeof item === "string") {
    text = item;
  } else if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    for (const key of ["text", "content", "draft", "option", "value"] as const) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        text = value;
        break;
      }
    }
    const wc = record.word_count;
    if (typeof wc === "number" && Number.isFinite(wc)) {
      wordCount = wc;
    } else if (typeof wc === "string" && /^\d+$/.test(wc.trim())) {
      wordCount = Number.parseInt(wc.trim(), 10);
    }
  }
  if (!text || !text.trim()) return null;
  return { text: text.trim(), word_count: wordCount };
}

/**
 * Normalize the raw `result` of a succeeded drafting_partner run into
 * renderable candidates. Supports `options` as strings or objects; falls
 * back to a top-level `text` string; skips unusable entries instead of
 * crashing the UI.
 */
export function normalizeDraftingOptions(
  result: Record<string, unknown> | null
): DraftingOption[] {
  if (!result) return [];
  const rawItems: unknown[] = Array.isArray(result.options)
    ? result.options
    : typeof result.text === "string"
      ? [result.text]
      : [];
  return rawItems
    .map(toDraftingOption)
    .filter((option): option is DraftingOption => option !== null);
}

/**
 * Render a free-form `result` field (length_check, flags, notes, …) as
 * human-readable text; returns null for missing/empty values.
 */
export function stringifyRunMetadata(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const parts = value
      .map(stringifyRunMetadata)
      .filter((part): part is string => part !== null);
    return parts.length ? parts.join(" · ") : null;
  }
  if (typeof value === "object") {
    const parts = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => {
        const rendered = stringifyRunMetadata(val);
        return rendered ? `${key}: ${rendered}` : null;
      })
      .filter((part): part is string => part !== null);
    return parts.length ? parts.join(" · ") : null;
  }
  return null;
}

/**
 * Documented story_editor output object living in
 * `AgentRunStatusResponse.result` on success (backend Story Editor agent).
 *
 * Declared loosely on purpose: LLM output can deviate from the schema (a list
 * arriving as `null`, items arriving as plain strings, extra keys), so the
 * Review & Editorial panel reads it through tolerant helpers instead of
 * trusting these shapes. `stringifyRunMetadata` renders any free-form field.
 */
export interface StoryEditorResult {
  /** {issue_type, severity, description, evidence, affected_artifacts, suggested_resolution} */
  continuity_findings?: unknown[] | Record<string, unknown> | null;
  /** {priority, problem, evidence, affected_artifacts, suggested_approach} */
  developmental_issues?: unknown[] | Record<string, unknown> | null;
  /** {location, original, proposed, reason, category} */
  line_copy_suggestions?: unknown[] | Record<string, unknown> | null;
  /** {location, expected, actual, suggestion} */
  prose_consistency_findings?: unknown[] | Record<string, unknown> | null;
  /** Author-facing questions the editor could not answer itself. */
  queries?: unknown[] | Record<string, unknown> | null;
  /** What the manuscript does well. */
  strengths?: unknown[] | Record<string, unknown> | null;
  /** Claims/checks the editor could not verify from the available material. */
  unverifiable?: unknown[] | Record<string, unknown> | null;
}

/** A continuity / developmental finding prepared for display as a card. */
export interface StoryEditorIssue {
  id: string;
  title: string;
  /** e.g. "Severity: high" or "Priority: P1" — text, never color alone. */
  levelLabel: string | null;
  body: string | null;
  evidence: string | null;
  artifacts: string | null;
  fix: string | null;
}

/** A text-level suggestion (line edit or style-sheet inconsistency). */
export interface StoryEditorSuggestion {
  id: string;
  location: string | null;
  beforeLabel: string;
  afterLabel: string;
  before: string | null;
  after: string | null;
  detail: string | null;
  category: string | null;
}

/** One titled block of findings of the same kind. */
export interface StoryEditorGroup<T> {
  heading: string;
  items: T[];
}

/** Everything the Review & Editorial panel renders for one run. */
export interface StoryEditorFindings {
  issueGroups: StoryEditorGroup<StoryEditorIssue>[];
  suggestionGroups: StoryEditorGroup<StoryEditorSuggestion>[];
  queries: string[];
  strengths: string[];
  unverifiable: string[];
  /** Total issue + suggestion items before any triage/dismissal. */
  total: number;
}

/**
 * Coerce any agent-reported list into plain records. Scalars become
 * `{ text }`, a lone object becomes a one-item list, unusable entries are
 * dropped — a malformed LLM payload must never crash the panel.
 */
function toEditorRecords(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (item && typeof item === "object") return [item as Record<string, unknown>];
      const text = stringifyRunMetadata(item);
      return text ? [{ text }] : [];
    });
  }
  if (value && typeof value === "object") return [value as Record<string, unknown>];
  const text = stringifyRunMetadata(value);
  return text ? [{ text }] : [];
}

/** First non-empty rendering among `keys` of a loosely-typed record. */
function readEditorText(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = stringifyRunMetadata(record[key]);
    if (value) return value;
  }
  return null;
}

function editorExcerpt(value: string, max = 70): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function toEditorIssues(
  value: unknown,
  runId: string,
  group: string,
  opts: {
    titleKeys: readonly string[];
    levelKeys: readonly string[];
    levelNoun: string;
    bodyKeys: readonly string[];
    fallbackTitle: (index: number) => string;
  }
): StoryEditorIssue[] {
  return toEditorRecords(value).map((record, index) => {
    const body = readEditorText(record, opts.bodyKeys);
    const rawTitle = readEditorText(record, opts.titleKeys);
    const title =
      rawTitle ?? (body ? editorExcerpt(body) : null) ?? opts.fallbackTitle(index + 1);
    const level = readEditorText(record, opts.levelKeys);
    return {
      id: `${runId}-${group}-${index}`,
      title,
      levelLabel: level ? `${opts.levelNoun}: ${level}` : null,
      body: body && body !== title ? body : null,
      evidence: readEditorText(record, ["evidence", "proof", "citation", "example"]),
      artifacts: readEditorText(record, [
        "affected_artifacts",
        "artifacts",
        "affected",
        "locations",
        "location",
        "chapters",
      ]),
      fix: readEditorText(record, [
        "suggested_resolution",
        "suggested_approach",
        "recommendation",
        "suggested_fix",
        "resolution",
        "fix",
      ]),
    };
  });
}

function toEditorSuggestions(
  value: unknown,
  runId: string,
  group: string,
  opts: {
    beforeKeys: readonly string[];
    beforeLabel: string;
    afterKeys: readonly string[];
    afterLabel: string;
    categoryKeys: readonly string[];
    detailKeys: readonly string[];
  }
): StoryEditorSuggestion[] {
  return toEditorRecords(value).map((record, index) => {
    const before = readEditorText(record, opts.beforeKeys);
    const after = readEditorText(record, opts.afterKeys);
    return {
      id: `${runId}-${group}-${index}`,
      location: readEditorText(record, [
        "location",
        "where",
        "position",
        "chapter",
        "section",
      ]),
      beforeLabel: opts.beforeLabel,
      afterLabel: opts.afterLabel,
      before,
      after,
      detail:
        readEditorText(record, opts.detailKeys) ??
        (before || after ? null : readEditorText(record, ["text", "description"])),
      category: readEditorText(record, opts.categoryKeys),
    };
  });
}

function toEditorNotes(value: unknown): string[] {
  return toEditorRecords(value)
    .map(
      (record) =>
        readEditorText(record, [
          "text",
          "question",
          "query",
          "note",
          "item",
          "strength",
          "issue",
          "description",
          "name",
        ]) ?? stringifyRunMetadata(record)
    )
    .filter((note): note is string => Boolean(note));
}

/**
 * Normalize the raw `result` of a succeeded story_editor run into renderable
 * findings. Tolerant by design: missing lists become empty groups, string
 * items are accepted where objects are documented, and every item gets a
 * stable `id` (run id + group + index) so the panel can track dismissal.
 */
export function normalizeStoryEditorFindings(
  runId: string,
  result: Record<string, unknown> | null
): StoryEditorFindings {
  const typed = (result ?? {}) as StoryEditorResult;

  const continuity = toEditorIssues(typed.continuity_findings, runId, "continuity", {
    titleKeys: ["issue_type", "type", "title", "heading", "issue"],
    levelKeys: ["severity", "level", "importance"],
    levelNoun: "Severity",
    bodyKeys: ["description", "detail", "problem", "summary", "text"],
    fallbackTitle: (n) => `Continuity finding ${n}`,
  });
  const developmental = toEditorIssues(typed.developmental_issues, runId, "developmental", {
    titleKeys: ["problem", "issue_type", "issue", "title", "heading"],
    levelKeys: ["priority", "severity", "level"],
    levelNoun: "Priority",
    bodyKeys: ["problem", "description", "detail", "summary", "text"],
    fallbackTitle: (n) => `Developmental issue ${n}`,
  });
  const lineEdits = toEditorSuggestions(typed.line_copy_suggestions, runId, "line", {
    beforeKeys: ["original", "current", "from", "as_written", "text"],
    beforeLabel: "Original",
    afterKeys: ["proposed", "replacement", "suggested", "to", "correction"],
    afterLabel: "Proposed",
    categoryKeys: ["category", "type", "kind"],
    detailKeys: ["reason", "rationale", "why", "note"],
  });
  const styleSheet = toEditorSuggestions(typed.prose_consistency_findings, runId, "prose", {
    beforeKeys: ["actual", "current", "found", "in_text"],
    beforeLabel: "In manuscript",
    afterKeys: ["expected", "should_be", "style_sheet", "stylesheet"],
    afterLabel: "Expected",
    categoryKeys: ["category", "rule", "type", "field"],
    detailKeys: ["suggestion", "recommendation", "reason", "note"],
  });

  const issueGroups: StoryEditorGroup<StoryEditorIssue>[] = [
    { heading: "Continuity findings", items: continuity },
    { heading: "Developmental issues", items: developmental },
  ].filter((section) => section.items.length > 0);
  const suggestionGroups: StoryEditorGroup<StoryEditorSuggestion>[] = [
    { heading: "Line & copy suggestions", items: lineEdits },
    { heading: "Prose consistency findings", items: styleSheet },
  ].filter((section) => section.items.length > 0);

  return {
    issueGroups,
    suggestionGroups,
    queries: toEditorNotes(typed.queries),
    strengths: toEditorNotes(typed.strengths),
    unverifiable: toEditorNotes(typed.unverifiable),
    total: continuity.length + developmental.length + lineEdits.length + styleSheet.length,
  };
}

/** Lifecycle status of one Story Studio workflow stage (backend `workflow.py`). */
export type StageStatus = "locked" | "in_progress" | "needs_review" | "approved";

export interface Stage {
  stage_type: string;
  position: number;
  status: StageStatus;
  approved_version_id: number | null;
}

/** Body returned by the approve endpoint: the stage just approved. */
export interface StageApprovalResult {
  stage_type: string;
  status: StageStatus;
}

/**
 * List the 8 workflow stages for a novel in pipeline order
 * (Story Studio: backend ensures the rows exist on first read).
 */
export function getStages(novelId: number, accessToken: string): Promise<Stage[]> {
  return apiFetch<Stage[]>(`/api/novels/${novelId}/stages`, accessToken);
}

/**
 * Approve a workflow stage. The backend marks it `approved`, records the
 * version and unlocks the next stage; no request body is required.
 */
export function approveStage(
  novelId: number,
  stageType: string,
  accessToken: string
): Promise<StageApprovalResult> {
  return apiRequest<StageApprovalResult>(
    `/api/novels/${novelId}/stages/${encodeURIComponent(stageType)}/approve`,
    accessToken,
    { method: "POST" }
  );
}

export type ExportFormat = "markdown" | "pdf" | "docx";

/**
 * Fallback filename extension per export format, used only when the
 * backend response omits a `Content-Disposition` header.
 */
const EXPORT_FILE_EXTENSIONS: Record<ExportFormat, string> = {
  markdown: "md",
  pdf: "pdf",
  docx: "docx",
};

/**
 * Download a novel export (Markdown, PDF or DOCX, Phase 3).
 *
 * Fetches the export endpoint with the bearer token attached (a plain
 * `<a href>` can't carry an Authorization header), then triggers a
 * client-side blob download using the filename the API suggested via
 * `Content-Disposition`.
 */
export async function downloadNovelExport(
  novelId: number,
  format: ExportFormat,
  accessToken: string
): Promise<void> {
  const res = await fetch(`${API_URL}/api/novels/${novelId}/export?format=${format}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      // response body wasn't JSON — fall back to the status text above
    }
    throw new Error(detail);
  }

  const disposition = res.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="?([^"]+)"?/);
  const filename = match?.[1] ?? `novel.${EXPORT_FILE_EXTENSIONS[format]}`;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
