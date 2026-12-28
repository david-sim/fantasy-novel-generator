export interface NovelSummary {
  id: number;
  title: string;
  genre?: string | null;
  tone?: string | null;
  synopsis?: string | null;
  chapter_count: number;
}

/**
 * Derived per-chapter status served by the backend (ARCHITECTURE §4.7.4).
 * The frontend renders the label, never computes it (single source of truth).
 */
export type ChapterStatus = "planned" | "empty" | "drafted" | "needs_review" | "approved";

/**
 * One chapter slot. Since the UX redesign (ARCHITECTURE §4.7.4, ADR-014) the
 * chapter row is the unit of generation: the plan's grid fields (`pov`,
 * `tense`, `word_count_target`, `goal`, `obstacle`, `outcome`) and the derived
 * `status` are additive — servers that predate the change omit them.
 */
export interface ChapterOut {
  id: number;
  chapter_number: number;
  title?: string | null;
  content?: string | null;
  summary?: string | null;
  pov?: string | null;
  tense?: string | null;
  word_count_target?: number | null;
  goal?: string | null;
  obstacle?: string | null;
  outcome?: string | null;
  status?: ChapterStatus | null;
}

/** Record lifecycle + provenance shared by canon/character/creature rows (§4.7.5). */
export type RecordStatus = "provisional" | "approved" | "discarded" | "superseded";
export type RecordProvenance = "writer" | "agent";

/**
 * Character record. `personality`/`abilities`/`status`/`provenance` are
 * additive (typed-canon materialization, ARCHITECTURE §4.7.5, ADR-015).
 */
export interface CharacterOut {
  id: number;
  name: string;
  role?: string | null;
  backstory?: string | null;
  personality?: string | null;
  abilities?: string | null;
  arc_summary?: string | null;
  status?: RecordStatus | null;
  provenance?: RecordProvenance | null;
}

/** Creature record; additive fields per ARCHITECTURE §4.7.5. */
export interface CreatureOut {
  id: number;
  name: string;
  species_type?: string | null;
  ecology?: string | null;
  magical_traits?: string | null;
  lore_description?: string | null;
  status?: RecordStatus | null;
  provenance?: RecordProvenance | null;
}

/**
 * Typed non-character/creature world/cast record (ARCHITECTURE §4.7.5):
 * place/faction/magic_rule/timeline_event/terminology/relationship/knowledge.
 * `record_type` stays an open string so future types render without a UI change.
 */
export interface CanonRecordOut {
  id: number;
  record_type: string;
  name: string;
  content?: string | null;
  status?: RecordStatus | null;
  provenance?: RecordProvenance | null;
}

export interface NovelDetail extends NovelSummary {
  chapters: ChapterOut[];
  characters: CharacterOut[];
  creatures: CreatureOut[];
  /** Additive on the UX-redesign backend; pre-change servers omit it. */
  canon_records?: CanonRecordOut[];
}

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

/**
 * Error thrown by {@link apiRequest} with the HTTP status and the machine
 * readable `code` when the FastAPI body served one (e.g. the approve gate's
 * `expected_artifact_missing`, ARCHITECTURE §4.7.3). `message` holds the
 * served `detail` so the UI can render the named missing-artifact copy
 * verbatim (REQ-038).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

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
    // FastAPI error bodies carry a human-readable `detail` (e.g. the 409
    // named missing-artifact message from the approve gate, ARCHITECTURE
    // §4.7.3). Surface it so the UI can render the served message verbatim.
    let detail: string | null = null;
    let code: string | null = null;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
      if (typeof body?.code === "string") code = body.code;
    } catch {
      // Non-JSON error body — fall back to the status line below.
    }
    throw new ApiError(
      detail ?? `API request to ${path} failed: ${res.status} ${res.statusText}`,
      res.status,
      code
    );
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

function apiPatch<T>(path: string, body: unknown, accessToken: string): Promise<T> {
  return apiRequest<T>(path, accessToken, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

function apiDelete<T>(path: string, accessToken: string): Promise<T> {
  return apiRequest<T>(path, accessToken, { method: "DELETE" });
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

/**
 * Body accepted by `POST /api/novels/{id}/agent-runs`. `chapter_id` is additive
 * from the UX redesign (ARCHITECTURE §4.7.2/§4.7.4): when set, draft/review runs
 * are scoped to that one chapter (REQ-040/041).
 */
export interface AgentRunCreateInput {
  agent_id: string;
  instruction: string;
  mode?: string | null;
  selected_text?: string | null;
  chapter_id?: number | null;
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
  /**
   * Additive from the compact-context contract (DESIGN_SPEC §3.20,
   * ARCHITECTURE §4.8.2, UI-ADR-13): the run's context manifest — versions
   * used, included/truncated/excluded records, per-block + total token
   * counts, the `degraded` flag and the author-visible `exclusion_note`.
   * Servers that predate the change omit it; every consumer must treat it
   * as optional and render the disclosure only when present.
   */
  input_manifest?: Record<string, unknown> | null;
}

/**
 * One rendered line-group of the surfaced context manifest (UI-ADR-13 /
 * REQ-045). The raw manifest shape comes from the server's
 * `build_context_manifest` and may vary, so everything is normalized to
 * text lines through `normalizeContextManifest` — content stays untrusted
 * data at render (React text nodes, never HTML).
 */
export interface ContextManifestView {
  /** Versions used, e.g. "brief v3 · agent · approved". */
  versions: string[];
  /** Included records, e.g. "Mara — character — approved". */
  included: string[];
  /** Truncated records, e.g. "Chapter 3 — 9,200 → 6,000 tokens (budget)". */
  truncated: string[];
  /** Excluded records, e.g. "Ferry Ledger — over the canon retrieval cap". */
  excluded: string[];
  /** Per-block estimated token counts, e.g. {label: "digest", value: "1,840"}. */
  blockTokens: { label: string; value: string }[];
  /** "12,480 of 16,000 est. tokens" summary line, null when unreported. */
  tokenSummary: string | null;
  /** True when the run ran with trimmed/excluded context (NFR-015). */
  degraded: boolean;
  /** Author-visible note naming what was excluded/truncated. */
  exclusionNote: string | null;
  /** The injected no-re-ask / flag-conflict contract text, when served. */
  contract: string | null;
}

function manifestRecords(manifest: Record<string, unknown>, keys: readonly string[]): Record<string, unknown>[] {
  for (const key of keys) {
    const value = manifest[key];
    if (Array.isArray(value) || (value && typeof value === "object") || typeof value === "string") {
      const records = toEditorRecords(value);
      if (records.length > 0) return records;
    }
  }
  return [];
}

function formatTokenCount(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return value.toLocaleString("en-US");
  const text = stringifyRunMetadata(value);
  return text || null;
}

/** One manifest record rendered as `name — extra parts` (skipping blanks). */
function manifestLine(record: Record<string, unknown>, keys: readonly string[]): string | null {
  const parts = keys
    .map((key) => {
      const value = stringifyRunMetadata(record[key]);
      return value || null;
    })
    .filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" — ") : null;
}

/**
 * Normalize a served `input_manifest` into renderable text (UI-ADR-13).
 * Tolerant by design, like the per-agent normalizers: missing blocks become
 * empty lists, records may be strings or objects, key spellings vary, and a
 * manifest with nothing renderable returns null so the disclosure hides
 * entirely rather than showing an empty box.
 */
export function normalizeContextManifest(
  manifest: Record<string, unknown> | null | undefined
): ContextManifestView | null {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return null;

  const versions = manifestRecords(manifest, ["versions", "artifact_versions"])
    .map((record) =>
      manifestLine(record, [
        "kind",
        "version_number",
        "version",
        "origin",
        "approval_status",
        "status",
        "text",
      ])
    )
    .filter((line): line is string => Boolean(line))
    .map((line) => line.replace(/^(.+?) — (\d+) —/, "$1 v$2 —"));

  const included = manifestRecords(manifest, ["included", "included_records"])
    .map((record) => manifestLine(record, ["name", "type", "record_type", "status", "text"]))
    .filter((line): line is string => Boolean(line));

  const truncated = manifestRecords(manifest, ["truncated", "truncated_records"])
    .map((record) => {
      const name =
        readRecordText(record, ["name", "label", "title", "text"]) ?? "Record";
      const from = formatTokenCount(record.from ?? record.from_tokens ?? record.original_tokens);
      const to = formatTokenCount(record.to ?? record.to_tokens ?? record.truncated_tokens);
      const reason = readRecordText(record, ["reason", "why", "note"]);
      const parts = [name];
      if (from || to) parts.push(`${from ?? "?"} → ${to ?? "?"} tokens`);
      if (reason) parts.push(reason);
      return parts.join(" — ");
    });

  const excluded = manifestRecords(manifest, ["excluded", "excluded_records"])
    .map((record) => {
      const name =
        readRecordText(record, ["name", "label", "title", "text"]) ?? "Record";
      const reason = readRecordText(record, ["reason", "why", "note"]);
      return reason ? `${name} — ${reason}` : name;
    });

  const tokenSource =
    (manifest.token_counts && typeof manifest.token_counts === "object" && !Array.isArray(manifest.token_counts)
      ? (manifest.token_counts as Record<string, unknown>)
      : null) ??
    (manifest.blocks && typeof manifest.blocks === "object" && !Array.isArray(manifest.blocks)
      ? (manifest.blocks as Record<string, unknown>)
      : null) ??
    (manifest.block_tokens && typeof manifest.block_tokens === "object" && !Array.isArray(manifest.block_tokens)
      ? (manifest.block_tokens as Record<string, unknown>)
      : null);
  const blockTokens = Object.entries(tokenSource ?? {})
    .map(([key, value]) => ({
      label: humanizeIdentifier(key),
      value: formatTokenCount(value) ?? stringifyRunMetadata(value) ?? "",
    }))
    .filter((entry) => entry.value !== "");

  const total = formatTokenCount(manifest.total_tokens ?? manifest.total);
  const cap = formatTokenCount(manifest.cap_tokens ?? manifest.cap ?? manifest.budget_tokens);
  const tokenSummary =
    total && cap
      ? `${total} of ${cap} est. tokens`
      : total
        ? `${total} est. tokens used`
        : null;

  const exclusionNote = readRecordText(manifest, ["exclusion_note", "excluded_note", "note"]);
  const contract = readRecordText(manifest, ["context_contract", "contract"]);
  const degraded =
    manifest.degraded === true ||
    Boolean(exclusionNote) ||
    truncated.length > 0 ||
    excluded.length > 0;

  const hasContent =
    versions.length + included.length + truncated.length + excluded.length + blockTokens.length > 0 ||
    tokenSummary !== null ||
    exclusionNote !== null ||
    contract !== null;
  if (!hasContent) return null;

  return {
    versions,
    included,
    truncated,
    excluded,
    blockTokens,
    tokenSummary,
    degraded,
    exclusionNote,
    contract,
  };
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
function readRecordText(record: Record<string, unknown>, keys: readonly string[]): string | null {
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
    const body = readRecordText(record, opts.bodyKeys);
    const rawTitle = readRecordText(record, opts.titleKeys);
    const title =
      rawTitle ?? (body ? editorExcerpt(body) : null) ?? opts.fallbackTitle(index + 1);
    const level = readRecordText(record, opts.levelKeys);
    return {
      id: `${runId}-${group}-${index}`,
      title,
      levelLabel: level ? `${opts.levelNoun}: ${level}` : null,
      body: body && body !== title ? body : null,
      evidence: readRecordText(record, ["evidence", "proof", "citation", "example"]),
      artifacts: readRecordText(record, [
        "affected_artifacts",
        "artifacts",
        "affected",
        "locations",
        "location",
        "chapters",
      ]),
      fix: readRecordText(record, [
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
    const before = readRecordText(record, opts.beforeKeys);
    const after = readRecordText(record, opts.afterKeys);
    return {
      id: `${runId}-${group}-${index}`,
      location: readRecordText(record, [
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
        readRecordText(record, opts.detailKeys) ??
        (before || after ? null : readRecordText(record, ["text", "description"])),
      category: readRecordText(record, opts.categoryKeys),
    };
  });
}

/**
 * Coerce any agent-reported list of notes/questions/warnings into plain
 * strings (objects first-match their `text`-like keys). Shared by the
 * Story Editor, Brief Coach, World & Cast, Architect and Readiness
 * normalizers — a malformed payload can never crash a renderer.
 */
function toNoteList(value: unknown): string[] {
  return toEditorRecords(value)
    .map(
      (record) =>
        readRecordText(record, [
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
    queries: toNoteList(typed.queries),
    strengths: toNoteList(typed.strengths),
    unverifiable: toNoteList(typed.unverifiable),
    total: continuity.length + developmental.length + lineEdits.length + styleSheet.length,
  };
}

/**
 * Turn an identifier like `brief_coach` or `line_copy` into display copy
 * ("Brief Coach", "Line Copy"). Used for agent names and field labels that
 * the served mapping does not provide as prose — display-only derivation,
 * never a stage→agent binding.
 */
export function humanizeIdentifier(value: string): string {
  return value
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Display name for an agent id served on a stage (e.g. "Brief Coach"). */
export function agentDisplayName(agentId: string): string {
  return humanizeIdentifier(agentId);
}

/**
 * UI copy for mode values served on stages (`stage.modes` entries). Purely
 * presentational: keys are mode values, and unknown/future modes fall back
 * to their humanized value, so the panel never breaks on a new mode.
 */
export const MODE_PRESENTATION: Record<string, { label: string; short: string; placeholder: string }> = {
  brainstorm: {
    label: "Brainstorm — ideas and directions",
    short: "Brainstorm",
    placeholder: "e.g. Brainstorm three ways the treaty could collapse in chapter 9…",
  },
  continue: {
    label: "Continue — pick up from the selected text",
    short: "Continue",
    placeholder: "e.g. Continue from the end of the pasted passage, keeping the tension rising…",
  },
  draft: {
    label: "Draft — write a scene from the brief",
    short: "Draft",
    placeholder: "e.g. Draft the scene where Mara first sees the frozen dragon, tense and quiet…",
  },
  rewrite: {
    label: "Rewrite — rework the selected text",
    short: "Rewrite",
    placeholder: "e.g. Rewrite the passage tighter, from Ilse's point of view…",
  },
  continuity: {
    label: "Continuity — timeline, facts and world rules",
    short: "Continuity",
    placeholder: "e.g. Check whether the siege timeline and Mara's injury still agree with chapters 1-4…",
  },
  developmental: {
    label: "Developmental — plot, pacing and character arcs",
    short: "Developmental",
    placeholder: "e.g. Is the mid-book slump real? Where does Kal's arc lose momentum…",
  },
  line_copy: {
    label: "Line & copy edit — sentence-level suggestions",
    short: "Line & copy",
    placeholder: "e.g. Tighten repeated phrasing and flag POV slips in this passage…",
  },
};

/** Presentation for a served mode value, tolerant of modes not seen yet. */
export function modePresentation(mode: string): { label: string; short: string; placeholder: string } {
  return (
    MODE_PRESENTATION[mode] ?? {
      label: humanizeIdentifier(mode),
      short: humanizeIdentifier(mode),
      placeholder: "Describe what the agent should do with your instruction…",
    }
  );
}

/* --------------------------------------------------------------------------
 * Per-agent result normalizers (DESIGN_SPEC §3.10 / §4.4). Each mirrors an
 * `output_schema` in backend/app/agents/prompts.json and is deliberately
 * tolerant: lists may arrive as null/objects/strings, extra keys are shown
 * verbatim, and malformed items are skipped rather than crashing the panel.
 * ------------------------------------------------------------------------ */

/** Brief Coach `output_schema`: clarifying questions + enhanced brief candidate. */
export interface BriefCoachResult {
  /** `clarifying_questions` */
  questions: string[];
  /** `enhanced_brief` flattened to field/value rows; empty when absent. */
  briefFields: { field: string; value: string }[];
  /** `change_summary` rendered as "field: what changed" lines. */
  changeSummary: string[];
  /** `assumptions` */
  assumptions: string[];
}

export function normalizeBriefCoachResult(
  result: Record<string, unknown> | null
): BriefCoachResult {
  const typed = (result ?? {}) as Record<string, unknown>;

  const brief = typed.enhanced_brief ?? typed.brief_candidate ?? typed.brief;
  let briefFields: { field: string; value: string }[] = [];
  if (typeof brief === "string") {
    const text = brief.trim();
    briefFields = text ? [{ field: "Enhanced brief", value: text }] : [];
  } else if (brief && typeof brief === "object") {
    briefFields = Object.entries(brief as Record<string, unknown>)
      .map(([key, value]) => ({ field: humanizeIdentifier(key), value: stringifyRunMetadata(value) ?? "" }))
      .filter((entry) => entry.value.trim().length > 0);
  }

  const summary = typed.change_summary ?? typed.changes;
  let changeSummary: string[] = [];
  if (Array.isArray(summary) || typeof summary === "string") {
    changeSummary = toNoteList(summary);
  } else if (summary && typeof summary === "object") {
    changeSummary = Object.entries(summary as Record<string, unknown>)
      .map(([key, value]) => {
        const rendered = stringifyRunMetadata(value);
        return rendered ? `${humanizeIdentifier(key)}: ${rendered}` : null;
      })
      .filter((line): line is string => line !== null);
  }

  return {
    questions: toNoteList(typed.clarifying_questions ?? typed.questions),
    briefFields,
    changeSummary,
    assumptions: toNoteList(typed.assumptions),
  };
}

/** One proposed canon record from World and Cast Builder. */
export interface CanonProposal {
  id: string;
  /** Display name (falls back to "Record N" when the agent omits one). */
  name: string;
  recordType: string | null;
  content: string | null;
  /** `suggested_status` — always provisional until the author approves. */
  suggestedStatus: string | null;
  confidence: string | null;
  relationships: string[];
  openQuestions: string[];
}

/** World and Cast Builder `output_schema`. */
export interface WorldCastResult {
  records: CanonProposal[];
  relationshipChanges: string[];
  warnings: string[];
}

export function normalizeWorldCastProposals(
  runId: string,
  result: Record<string, unknown> | null
): WorldCastResult {
  const typed = (result ?? {}) as Record<string, unknown>;
  const records = toEditorRecords(typed.records ?? typed.canon_records ?? typed.proposals).map(
    (record, index) => ({
      id: `${runId}-record-${index}`,
      name:
        readRecordText(record, ["name", "title", "label"]) ?? `Record ${index + 1}`,
      recordType: readRecordText(record, ["type", "record_type", "category"]),
      content: readRecordText(record, ["content", "description", "details", "summary", "text"]),
      suggestedStatus: readRecordText(record, ["suggested_status", "status"]),
      confidence: readRecordText(record, ["confidence", "confidence_level", "certainty"]),
      relationships: toNoteList(record.relationships ?? record.relationship_links),
      openQuestions: toNoteList(record.open_questions ?? record.questions),
    })
  );
  return {
    records,
    relationshipChanges: toNoteList(typed.relationship_changes ?? typed.relationships),
    warnings: toNoteList(typed.warnings),
  };
}

/** One chapter/entry row of the Story Architect outline grid. */
export interface OutlineEntry {
  id: string;
  /** "Chapter 3" when numbered, else "Outline entry N". */
  label: string;
  title: string | null;
  pov: string | null;
  tense: string | null;
  wordTarget: string | null;
  /** Remaining beat fields (location, goal, obstacle, outcome, notes, …). */
  details: { label: string; value: string }[];
}

/** Story Architect `output_schema`: direction, question/ending, grid, flags. */
export interface ArchitectResult {
  seriesDirection: string | null;
  bookQuestion: string | null;
  bookEnding: string | null;
  outline: OutlineEntry[];
  sceneCards: string[];
  risks: string[];
  assumptions: string[];
  openQuestions: string[];
}

export function normalizeArchitectOutline(
  runId: string,
  result: Record<string, unknown> | null
): ArchitectResult {
  const typed = (result ?? {}) as Record<string, unknown>;
  const consumed = new Set([
    "chapter",
    "chapter_number",
    "number",
    "n",
    "title",
    "heading",
    "name",
    "pov",
    "point_of_view",
    "tense",
    "word_count_target",
    "word_target",
    "target_words",
  ]);

  const outline = toEditorRecords(typed.outline ?? typed.chapters ?? typed.chapter_grid).map(
    (record, index) => {
      const number = readRecordText(record, ["chapter", "chapter_number", "number", "n"]);
      const title = readRecordText(record, ["title", "heading", "name"]);
      // A scalar item coerced by toEditorRecords arrives as `{ text }` only.
      const keys = Object.keys(record);
      const plainText =
        keys.length === 1 && keys[0] === "text" ? stringifyRunMetadata(record.text) : null;
      const details = plainText
        ? [{ label: "Plan", value: plainText }]
        : Object.entries(record)
            .filter(([key]) => !consumed.has(key))
            .map(([key, value]) => ({
              label: humanizeIdentifier(key),
              value: stringifyRunMetadata(value) ?? "",
            }))
            .filter((entry) => entry.value.trim().length > 0);
      return {
        id: `${runId}-outline-${index}`,
        label: number ? `Chapter ${number}` : (title ?? `Outline entry ${index + 1}`),
        title,
        pov: readRecordText(record, ["pov", "point_of_view"]),
        tense: readRecordText(record, ["tense"]),
        wordTarget: readRecordText(record, ["word_count_target", "word_target", "target_words"]),
        details,
      };
    }
  );

  return {
    seriesDirection: readRecordText(typed, ["series_direction", "series"]),
    bookQuestion: readRecordText(typed, ["book_question", "central_question", "question"]),
    bookEnding: readRecordText(typed, ["book_ending_direction", "book_ending", "ending_direction"]),
    outline,
    sceneCards: toNoteList(typed.scene_cards ?? typed.scene_board),
    risks: toNoteList(typed.risks ?? typed.causal_flags),
    assumptions: toNoteList(typed.assumptions),
    openQuestions: toNoteList(typed.open_questions ?? typed.questions),
  };
}

export type ReadinessStatus = "complete" | "incomplete" | "not_applicable" | "unknown";

/** One publication-readiness checklist item. */
export interface ReadinessItem {
  label: string;
  status: ReadinessStatus;
  /** Text version of the status — the UI never relies on color alone. */
  statusLabel: string;
  notes: string | null;
}

/** Publication Readiness Advisor `output_schema`. */
export interface ReadinessResult {
  route: string | null;
  checklist: ReadinessItem[];
  missingMaterials: string[];
  warnings: string[];
}

const READINESS_STATUS_LABELS: Record<Exclude<ReadinessStatus, "unknown">, string> = {
  complete: "Complete",
  incomplete: "Incomplete",
  not_applicable: "Not applicable",
};

function classifyReadinessStatus(raw: string | null): { status: ReadinessStatus; label: string } {
  const value = (raw ?? "").trim().toLowerCase().replace(/[\s\-/]+/g, "_");
  if (!value) return { status: "unknown", label: "No status reported" };
  if (/(^|_)not_?(applicable|available)|n_a|^na$/.test(value)) {
    return { status: "not_applicable", label: READINESS_STATUS_LABELS.not_applicable };
  }
  if (/incomplete|pending|missing|not_started|not_done/.test(value)) {
    return { status: "incomplete", label: READINESS_STATUS_LABELS.incomplete };
  }
  if (/complete|done|finished|ready/.test(value)) {
    return { status: "complete", label: READINESS_STATUS_LABELS.complete };
  }
  return { status: "unknown", label: humanizeIdentifier(value) };
}

export function normalizeReadinessChecklist(
  result: Record<string, unknown> | null
): ReadinessResult {
  const typed = (result ?? {}) as Record<string, unknown>;
  const checklist = toEditorRecords(typed.checklist ?? typed.items).map((record, index) => {
    const label =
      readRecordText(record, ["item", "label", "check", "name", "task", "text"]) ??
      `Check ${index + 1}`;
    const raw = readRecordText(record, ["status", "state", "result"]);
    const classified = classifyReadinessStatus(raw);
    return {
      label,
      status: classified.status,
      statusLabel: classified.label,
      notes: readRecordText(record, ["notes", "note", "comment", "detail"]),
    };
  });
  const route = readRecordText(typed, ["route", "path"]);
  return {
    route: route ? humanizeIdentifier(route) : null,
    checklist,
    missingMaterials: toNoteList(typed.missing_materials ?? typed.missing),
    warnings: toNoteList(typed.warnings),
  };
}

/** Fallback rendering for a served agent without a dedicated renderer. */
export interface GenericResultSection {
  heading: string;
  lines: string[];
}

export function normalizeGenericResult(
  result: Record<string, unknown> | null
): GenericResultSection[] {
  if (!result) return [];
  return Object.entries(result)
    .map(([key, value]) => ({
      heading: humanizeIdentifier(key),
      lines: Array.isArray(value)
        ? toNoteList(value)
        : (() => {
            const text = stringifyRunMetadata(value);
            return text ? [text] : [];
          })(),
    }))
    .filter((section) => section.lines.length > 0);
}

/**
 * Renderer dispatch: agent_id → normalizer. Keys exist per agent because
 * renderers are *keyed by* the served `agent_id` (DESIGN_SPEC §3.10); the
 * stage→agent *binding* itself is never computed here — it comes from the
 * stages response. Unknown/served-later agent ids fall back to the generic
 * renderer instead of disappearing from the UI.
 */
export const AGENT_RESULT_RENDERERS: Record<
  string,
  (runId: string, result: Record<string, unknown> | null) => unknown
> = {
  brief_coach: (_runId, result) => normalizeBriefCoachResult(result),
  world_and_cast_builder: (runId, result) => normalizeWorldCastProposals(runId, result),
  story_architect: (runId, result) => normalizeArchitectOutline(runId, result),
  drafting_partner: (_runId, result) => normalizeDraftingOptions(result),
  story_editor: (runId, result) => normalizeStoryEditorFindings(runId, result),
  publication_readiness_advisor: (_runId, result) => normalizeReadinessChecklist(result),
};

/** True when `agentId` has a dedicated (non-generic) result renderer. */
export function hasDedicatedRenderer(agentId: string): boolean {
  return Object.prototype.hasOwnProperty.call(AGENT_RESULT_RENDERERS, agentId);
}

/* --------------------------------------------------------------------------
 * Answer-loop + chapter-section helpers (T-057 UX fixes; T-060 per-question,
 * multi-turn upgrade). Pure, exported and unit-tested under `node --test` —
 * the .tsx views consume these, they never re-implement the rules inline.
 * ------------------------------------------------------------------------ */

/** One question the agent asked plus the answer the author chose to give. */
export interface AnsweredQuestionPair {
  question: string;
  answer: string;
}

/**
 * Normalization used to recognize the SAME question across clarification
 * rounds (pre-fill + accumulation): trim, casefold, collapse whitespace.
 */
export function questionMatchKey(question: string): string {
  return question.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Build the per-question (question, answer) pairs the author actually filled
 * in from `QuestionAnswerForm`'s index-keyed answer map. Blank answers (and
 * blank questions) are skipped, and every value is trimmed.
 */
export function collectAnsweredQuestions(
  questions: readonly string[],
  answers: Readonly<Record<number, string | undefined>>
): AnsweredQuestionPair[] {
  return questions
    .map((question, index) => ({
      question: question.trim(),
      answer: (answers[index] ?? "").trim(),
    }))
    .filter((entry) => entry.question !== "" && entry.answer !== "");
}

/**
 * Accumulate the clarification history across rounds: pairs keep first-seen
 * order and first-seen question wording, a newer answer to an already-answered
 * question overwrites the older one (matched case/whitespace-insensitively),
 * and blank pairs are dropped. This is what stops the agent re-asking settled
 * questions (T-060 multi-turn).
 */
export function mergeAnsweredQuestions(
  prior: readonly AnsweredQuestionPair[],
  next: readonly AnsweredQuestionPair[]
): AnsweredQuestionPair[] {
  const merged = new Map<string, AnsweredQuestionPair>();
  for (const entry of [...prior, ...next]) {
    const question = entry.question.trim();
    const answer = entry.answer.trim();
    if (question === "" || answer === "") continue;
    const key = questionMatchKey(question);
    const existing = merged.get(key);
    if (existing) existing.answer = answer;
    else merged.set(key, { question, answer });
  }
  return [...merged.values()];
}

/**
 * Pre-fill the per-question inputs from the accumulated history so round N
 * only asks the author to add or edit the genuinely new questions. Keyed by
 * question index; questions never answered before get no entry (empty box).
 */
export function prefillAnswersFromHistory(
  questions: readonly string[],
  history: readonly AnsweredQuestionPair[]
): Record<number, string> {
  const answered = new Map<string, string>();
  for (const entry of history) {
    const question = entry.question.trim();
    const answer = entry.answer.trim();
    if (question === "" || answer === "") continue;
    const key = questionMatchKey(question);
    if (!answered.has(key)) answered.set(key, answer);
  }
  const prefilled: Record<number, string> = {};
  questions.forEach((question, index) => {
    const prior = answered.get(questionMatchKey(question));
    if (prior) prefilled[index] = prior;
  });
  return prefilled;
}

/**
 * Compose the follow-up instruction for an explicit "Send my answers" press:
 * EVERY accumulated Q/A pair (rounds 1..N, not just the current round) rides
 * along as a numbered pair, with `purpose` naming what the next pass should
 * do. Unanswered questions are simply skipped — the loop ends when the agent
 * returns its final output instead of further questions.
 */
export function buildAnsweredQuestionsInstruction(
  history: readonly AnsweredQuestionPair[],
  purpose?: string
): string {
  const entries = history
    .map((entry) => ({ question: entry.question.trim(), answer: entry.answer.trim() }))
    .filter((entry) => entry.question !== "" && entry.answer !== "");
  if (entries.length === 0) return "";
  const closing = purpose?.trim() || "Use my answers in your next pass.";
  const lines: string[] = ["My answers — every round so far. Do not ask these again:", ""];
  entries.forEach((entry, index) => {
    lines.push(`Q${index + 1}: ${entry.question}`, `A${index + 1}: ${entry.answer}`, "");
  });
  lines.push(closing);
  return lines.join("\n");
}

/**
 * Stage types at which chapter slots are expected in the Story Studio nav
 * (T-057 fix 2): the Story Architect plans the grid from `story_design`
 * onward; earlier stages (creative brief, world & cast) have no chapters yet.
 */
export const CHAPTER_EXPECTED_STAGES: readonly string[] = [
  "story_design",
  "draft",
  "structural_review",
  "editorial_passes",
  "publication_preparation",
  "final_checks",
];

/**
 * Whether the Chapters section (left-nav group + center add-chapter hint)
 * renders: once chapter slots exist, or from `story_design` onward while the
 * grid is still being created. Hidden for early stages with no chapters.
 */
export function chapterSectionVisible(
  chapterCount: number,
  stageType: string | null | undefined
): boolean {
  if (chapterCount > 0) return true;
  return typeof stageType === "string" && CHAPTER_EXPECTED_STAGES.includes(stageType);
}

/** Lifecycle status of one Story Studio workflow stage (backend `workflow.py`). */
export type StageStatus = "locked" | "in_progress" | "needs_review" | "approved";/**
 * One Story Studio workflow stage as served by
 * `GET /api/novels/{id}/stages`.
 *
 * Since the Story Studio wiring change (DESIGN_SPEC §3.10 / Architecture
 * §4.2, ADR-010) the response is additive: each stage also carries the
 * backend-owned `STAGE_AGENT_MAP` binding for that stage. The UI renders
 * the agent panel **only** from these served fields — it must not keep its
 * own stage→agent table:
 *
 * - `agent_id`: the agent this stage offers. `null` marks an author-only
 *   stage (`final_checks`); `undefined` means the backend predates the
 *   additive contract, so no agent controls may be shown.
 * - `modes`: mode values to offer, in offer order (e.g. `line_copy` before
 *   `continuity` on `editorial_passes`). Absent/empty = single-pass agent.
 * - `default_mode`: the mode preselected in the UI.
 * - `label`: human-readable stage name (e.g. "Creative Brief").
 */
export interface Stage {
  stage_type: string;
  position: number;
  status: StageStatus;
  approved_version_id: number | null;
  agent_id?: string | null;
  modes?: string[] | null;
  default_mode?: string | null;
  label?: string | null;
  /**
   * Approve-gate fields served additively by `GET /stages` (ADR-016,
   * ARCHITECTURE §4.7.3) from the server-side `stage_ready` predicate:
   * - `artifact_kind`: the expected artifact kind for this stage.
   * - `approve_ready`: true when the expected artifact exists — Approve may
   *   enable only from this value (UI-ADR-8 / REQ-038).
   * - `approve_blocker`: named missing-artifact message to render while the
   *   button is disabled.
   * All optional so a pre-change backend keeps rendering (approve then falls
   * back to the status-only gate; the server still enforces the 409).
   */
  artifact_kind?: ArtifactKind | string | null;
  approve_ready?: boolean | null;
  approve_blocker?: string | null;
}

/**
 * Approve-gate presentation derived from the served readiness fields
 * (UI-ADR-8 / REQ-038). The disabled button is presentation only — the
 * backend's 409 on `POST /approve` is the actual gate (ARCHITECTURE §4.7.3).
 *
 * - `approve_ready === true`  → enabled, no blocker.
 * - `approve_ready === false` → disabled with the served `approve_blocker`
 *   message (generic fallback copy when the server omitted the string).
 * - `approve_ready == null`   → the backend predates the additive fields;
 *   enabled so status-only behavior (REQ-032) applies. Never guess `false`.
 */
export function approveGateFor(stage: Stage): {
  enabled: boolean;
  blocker: string | null;
} {
  if (stage.approve_ready === false) {
    return {
      enabled: false,
      blocker:
        stage.approve_blocker?.trim() ||
        `This stage has no accepted ${stage.artifact_kind ?? "artifact"} yet — produce it first (Propose or Start, then Accept), then Approve.`,
    };
  }
  return { enabled: true, blocker: null };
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

/* --------------------------------------------------------------------------
 * Propose-first (DESIGN_SPEC §3.13, ARCHITECTURE §4.7.2, ADR-013).
 * `GET /propose-instruction` is a pure read that returns a server-built,
 * author-editable instruction. It never enqueues a run, and the frontend must
 * not POST /agent-runs from it — only an explicit submit runs (REQ-039/031).
 * ------------------------------------------------------------------------ */

export interface ProposeInstructionParams {
  stage_type: string;
  mode?: string | null;
  chapter_id?: number | null;
}

/** 200 response of `GET /api/novels/{id}/propose-instruction`. */
export interface ProposeInstructionResponse {
  instruction: string;
}

export function getProposeInstruction(
  novelId: number,
  params: ProposeInstructionParams,
  accessToken: string
): Promise<ProposeInstructionResponse> {
  const query = new URLSearchParams({ stage_type: params.stage_type });
  if (params.mode) query.set("mode", params.mode);
  if (params.chapter_id !== null && params.chapter_id !== undefined) {
    query.set("chapter_id", String(params.chapter_id));
  }
  return apiFetch<ProposeInstructionResponse>(
    `/api/novels/${novelId}/propose-instruction?${query.toString()}`,
    accessToken
  );
}

/* --------------------------------------------------------------------------
 * Chapter slots + per-chapter draft/review CRUD (ARCHITECTURE §4.7.4,
 * ADR-014, REQ-040/041/043). All endpoints are owner-scoped (NFR-001).
 * ------------------------------------------------------------------------ */

/** `GET /api/novels/{id}/chapters` — ordered slot rows with derived status. */
export function getChapters(novelId: number, accessToken: string): Promise<ChapterOut[]> {
  return apiFetch<ChapterOut[]>(`/api/novels/${novelId}/chapters`, accessToken);
}

export interface ChapterCreateInput {
  title?: string | null;
  content?: string | null;
  pov?: string | null;
  tense?: string | null;
  word_count_target?: number | null;
  goal?: string | null;
  obstacle?: string | null;
  outcome?: string | null;
}

/** `POST /api/novels/{id}/chapters` — manual chapter slot (REQ-043). */
export function createChapter(
  novelId: number,
  body: ChapterCreateInput,
  accessToken: string
): Promise<ChapterOut> {
  return apiPost<ChapterOut>(`/api/novels/${novelId}/chapters`, body, accessToken);
}

/**
 * `PATCH /api/novels/{id}/chapters/{chapterId}` — persists manuscript content
 * + slot fields. This is what makes Draft "Insert" durable per chapter
 * (REQ-012/041 — the old local-only insert is the corrected defect).
 */
export function updateChapter(
  novelId: number,
  chapterId: number,
  body: Partial<ChapterCreateInput> & { summary?: string | null },
  accessToken: string
): Promise<ChapterOut> {
  return apiPatch<ChapterOut>(
    `/api/novels/${novelId}/chapters/${chapterId}`,
    body,
    accessToken
  );
}

/** `DELETE /api/novels/{id}/chapters/{chapterId}`. */
export function deleteChapter(
  novelId: number,
  chapterId: number,
  accessToken: string
): Promise<void> {
  return apiRequest<void>(`/api/novels/${novelId}/chapters/${chapterId}`, accessToken, {
    method: "DELETE",
  });
}

/* --------------------------------------------------------------------------
 * Characters / Creatures / Canon records — manual create/edit (ADR-015,
 * ARCHITECTURE §4.7.5, REQ-042/043). Manual records save with
 * `provenance="writer"` server-side; agent materialization uses "agent".
 * ------------------------------------------------------------------------ */

export interface CharacterCreateInput {
  name: string;
  role?: string | null;
  backstory?: string | null;
  personality?: string | null;
  abilities?: string | null;
  arc_summary?: string | null;
}

export type CharacterUpdateInput = Partial<CharacterCreateInput> & {
  status?: RecordStatus;
};

export function createCharacter(
  novelId: number,
  body: CharacterCreateInput,
  accessToken: string
): Promise<CharacterOut> {
  return apiPost<CharacterOut>(`/api/novels/${novelId}/characters`, body, accessToken);
}

export function updateCharacter(
  novelId: number,
  characterId: number,
  body: CharacterUpdateInput,
  accessToken: string
): Promise<CharacterOut> {
  return apiPatch<CharacterOut>(
    `/api/novels/${novelId}/characters/${characterId}`,
    body,
    accessToken
  );
}

export function deleteCharacter(
  novelId: number,
  characterId: number,
  accessToken: string
): Promise<void> {
  return apiRequest<void>(`/api/novels/${novelId}/characters/${characterId}`, accessToken, {
    method: "DELETE",
  });
}

export interface CreatureCreateInput {
  name: string;
  species_type?: string | null;
  ecology?: string | null;
  magical_traits?: string | null;
  lore_description?: string | null;
}

export type CreatureUpdateInput = Partial<CreatureCreateInput> & {
  status?: RecordStatus;
};

export function createCreature(
  novelId: number,
  body: CreatureCreateInput,
  accessToken: string
): Promise<CreatureOut> {
  return apiPost<CreatureOut>(`/api/novels/${novelId}/creatures`, body, accessToken);
}

export function updateCreature(
  novelId: number,
  creatureId: number,
  body: CreatureUpdateInput,
  accessToken: string
): Promise<CreatureOut> {
  return apiPatch<CreatureOut>(
    `/api/novels/${novelId}/creatures/${creatureId}`,
    body,
    accessToken
  );
}

export function deleteCreature(
  novelId: number,
  creatureId: number,
  accessToken: string
): Promise<void> {
  return apiRequest<void>(`/api/novels/${novelId}/creatures/${creatureId}`, accessToken, {
    method: "DELETE",
  });
}

/** `GET /api/novels/{id}/canon-records` — typed world/cast records. */
export function getCanonRecords(
  novelId: number,
  accessToken: string
): Promise<CanonRecordOut[]> {
  return apiFetch<CanonRecordOut[]>(`/api/novels/${novelId}/canon-records`, accessToken);
}

export interface CanonRecordCreateInput {
  name: string;
  record_type: string;
  content?: string | null;
}

export type CanonRecordUpdateInput = Partial<CanonRecordCreateInput> & {
  status?: RecordStatus;
};

export function createCanonRecord(
  novelId: number,
  body: CanonRecordCreateInput,
  accessToken: string
): Promise<CanonRecordOut> {
  return apiPost<CanonRecordOut>(`/api/novels/${novelId}/canon-records`, body, accessToken);
}

export function updateCanonRecord(
  novelId: number,
  recordId: number,
  body: CanonRecordUpdateInput,
  accessToken: string
): Promise<CanonRecordOut> {
  return apiPatch<CanonRecordOut>(
    `/api/novels/${novelId}/canon-records/${recordId}`,
    body,
    accessToken
  );
}

export function deleteCanonRecord(
  novelId: number,
  recordId: number,
  accessToken: string
): Promise<void> {
  return apiRequest<void>(`/api/novels/${novelId}/canon-records/${recordId}`, accessToken, {
    method: "DELETE",
  });
}

/* --------------------------------------------------------------------------
 * Artifacts API — accept → persist → retrieve (ADR-012, DESIGN_SPEC §3.11,
 * ARCHITECTURE §4.5). "Accept" in the Story Studio panel writes the accepted
 * candidate as an ArtifactVersion of the stage's fixed kind, so the work is
 * durable, survives reloads, and feeds forward to the next stage instead of
 * living in component state. Accept never changes stage status; versions are
 * written `provisional` (approved only when the stage is approved).
 * ------------------------------------------------------------------------ */

/** Artifact kinds the accept flow persists (mirrors models.py `ARTIFACT_KINDS`). */
export type ArtifactKind =
  | "brief"
  | "canon"
  | "plan"
  | "manuscript"
  | "review"
  | "checklist"
  | "final_review";

/** One `Artifact` row as served by the artifacts API. */
export interface Artifact {
  id: number;
  kind: string;
  current_version_number: number;
}

/** Body accepted by `POST /api/artifacts/{artifact_id}/versions`. */
export interface ArtifactVersionCreateInput {
  /** Serialized accepted content — a JSON string for agent candidates. */
  content: string;
  /** `agent` for accepted agent output, `writer` for author-authored records. */
  origin?: "agent" | "writer";
  /** Accept always writes `provisional`; approval is a separate action. */
  approval_status?: "provisional" | "approved";
  /** Provenance, e.g. `{ run_id }`. Older servers ignore the extra field. */
  source_context?: Record<string, unknown> | null;
  /**
   * ADR-021 / ARCHITECTURE §4.8.3 (REQ-046): the author's "what changed"
   * note stored with the version row. Additive — servers that predate the
   * change ignore it; readers must treat it as optional.
   */
  change_summary?: string | null;
}

/** 201 response of `POST /api/artifacts/{artifact_id}/versions`. */
export interface ArtifactVersionCreated {
  id: number;
  version_number: number;
}

/**
 * One entry of `GET /api/artifacts/{artifact_id}/versions`. `content` and
 * `source_context` are additive fields from the accept→persist backend change
 * (ARCHITECTURE §4.5); servers that predate it return metadata only, so every
 * consumer must treat `content` as optional.
 */
export interface ArtifactVersionInfo {
  version_number: number;
  origin?: string | null;
  approval_status?: string | null;
  content?: string | null;
  source_context?: Record<string, unknown> | null;
  /**
   * Additive from the editable-versioned-outputs change (ADR-021,
   * ARCHITECTURE §4.8.3): the author's change note and the server row
   * timestamp. Pre-change servers omit both — history views must fall
   * back gracefully.
   */
  change_summary?: string | null;
  created_at?: string | null;
}

/**
 * Stage (`stage_type`) → artifact kind persisted by Accept. Single fact table,
 * mirrored from ARCHITECTURE §4.5 / DESIGN_SPEC §3.11. This binds a stage to a
 * *kind* — never to an agent; the stage→agent binding stays served data.
 */
export const STAGE_ARTIFACT_KINDS: Record<string, ArtifactKind> = {
  creative_brief: "brief",
  world_and_cast: "canon",
  story_design: "plan",
  draft: "manuscript",
  structural_review: "review",
  editorial_passes: "review",
  publication_preparation: "checklist",
  final_checks: "final_review",
};

/**
 * Agent → kind fallback for served stage types the table does not know yet,
 * so a future stage mapped to a known agent still persists correctly.
 */
export const AGENT_ARTIFACT_KINDS: Record<string, ArtifactKind> = {
  brief_coach: "brief",
  world_and_cast_builder: "canon",
  story_architect: "plan",
  drafting_partner: "manuscript",
  story_editor: "review",
  publication_readiness_advisor: "checklist",
};

/** Artifact kind Accept persists for a served stage (null = nothing to accept). */
export function acceptArtifactKindFor(stage: {
  stage_type: string;
  agent_id?: string | null;
}): ArtifactKind | null {
  const fromStage = STAGE_ARTIFACT_KINDS[stage.stage_type];
  if (fromStage) return fromStage;
  return typeof stage.agent_id === "string" ? AGENT_ARTIFACT_KINDS[stage.agent_id] ?? null : null;
}

/** `POST /api/novels/{novel_id}/artifacts` — create the artifact container. */
export function createArtifact(
  novelId: number,
  kind: ArtifactKind | string,
  accessToken: string
): Promise<Artifact> {
  return apiPost<Artifact>(`/api/novels/${novelId}/artifacts`, { kind }, accessToken);
}

/** `GET /api/novels/{novel_id}/artifacts` — used for find-or-create by kind. */
export function listArtifacts(novelId: number, accessToken: string): Promise<Artifact[]> {
  return apiFetch<Artifact[]>(`/api/novels/${novelId}/artifacts`, accessToken);
}

/** `POST /api/artifacts/{artifact_id}/versions` — snapshot accepted content. */
export function createArtifactVersion(
  artifactId: number,
  body: ArtifactVersionCreateInput,
  accessToken: string
): Promise<ArtifactVersionCreated> {
  return apiPost<ArtifactVersionCreated>(
    `/api/artifacts/${artifactId}/versions`,
    body,
    accessToken
  );
}

/** `GET /api/artifacts/{artifact_id}/versions` — version metadata (+ content on current servers). */
export function getArtifactVersions(
  artifactId: number,
  accessToken: string
): Promise<ArtifactVersionInfo[]> {
  return apiFetch<ArtifactVersionInfo[]>(
    `/api/artifacts/${artifactId}/versions`,
    accessToken
  );
}

/* --------------------------------------------------------------------------
 * Editable + versioned outputs (ADR-021/022, DESIGN_SPEC §3.19, UI-ADR-12,
 * ARCHITECTURE §4.8.3, REQ-046–REQ-048). Every accepted output is editable:
 * a save NEVER mutates a stored version — it appends a new immutable
 * `writer` version carrying `{edited_from, stage_type}` + `change_summary`.
 * History reads `GET /artifacts/{id}/versions` (already content-bearing);
 * restore is `POST /artifacts/{id}/versions/{n}/restore`, which copies the
 * chosen content into a NEW version (origin `writer`, `restored_from`).
 * ------------------------------------------------------------------------ */

export interface ArtifactEditVersionInput {
  /** Serialized edited content (JSON string of the artifact document). */
  content: string;
  /** Version number the edit was seeded from (`source_context.edited_from`). */
  editedFrom: number;
  /** Author's optional "what changed" note → the row's `change_summary`. */
  changeSummary?: string | null;
  /** Owning stage_type, kept in `source_context` (per the accept contract). */
  stageType?: string | null;
  /**
   * Update path alias for the same append-only write. There is deliberately
   * NO in-place content update endpoint (§4.8.3): an "update" always creates
   * the next version via `POST /artifacts/{id}/versions`.
   */
}

/** 201 response of the edit/save version write. */
export interface ArtifactVersionUpdated {
  id?: number;
  version_number: number;
}

/**
 * Save a pencil edit as a NEW version (REQ-046/047): origin `writer`,
 * `provisional`, `source_context: {edited_from, stage_type}`, `change_summary`.
 * Prior versions stay byte-identical — the backend `snapshot` increments the
 * version number and no endpoint rewrites content in place.
 */
export function editArtifactVersion(
  artifactId: number,
  input: ArtifactEditVersionInput,
  accessToken: string
): Promise<ArtifactVersionUpdated> {
  const summary = input.changeSummary?.trim();
  return createArtifactVersion(
    artifactId,
    {
      content: input.content,
      origin: "writer",
      approval_status: "provisional",
      source_context: {
        edited_from: input.editedFrom,
        ...(input.stageType ? { stage_type: input.stageType } : {}),
      },
      ...(summary ? { change_summary: summary } : {}),
    },
    accessToken
  );
}

/**
 * Restore a historical version as a NEW version (REQ-048): the backend
 * copies the chosen content forward (`origin=writer`,
 * `source_context={restored_from}`) and makes it current; the historical
 * row is never rewritten.
 */
export function restoreArtifactVersion(
  artifactId: number,
  versionNumber: number,
  accessToken: string
): Promise<ArtifactVersionUpdated> {
  return apiRequest<ArtifactVersionUpdated>(
    `/api/artifacts/${artifactId}/versions/${versionNumber}/restore`,
    accessToken,
    { method: "POST" }
  );
}

/**
 * Render a stored version's content for display/diff: pretty-printed JSON
 * when parseable, raw text otherwise. Deterministic and lossless so the
 * diff reads like the document, not like a one-line blob.
 */
export function formatVersionContentForDisplay(content: string | null | undefined): string {
  if (typeof content !== "string") return "";
  const trimmed = content.trim();
  if (!trimmed) return content ?? "";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return content;
  }
}

/** One line of a read-only client diff (UI-ADR-12 §3.19 "history" state). */
export interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
}

/** Diff blow-up guard: beyond this many lines the two sides collapse to a
 * full del+add block instead of an O(n·m) LCS table. */
const DIFF_MAX_LINES = 1500;

/**
 * Deterministic line diff (LCS backtrace) between two version contents —
 * pure, client-side, no new dependency. Used to render the read-only diff
 * between a selected version and the current one (§3.19).
 */
export function diffLineTexts(from: string, to: string): DiffLine[] {
  const a = from.split(/\r?\n/);
  const b = to.split(/\r?\n/);
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return [...a.map((text) => ({ type: "del" as const, text })), ...b.map((text) => ({ type: "add" as const, text }))];
  }
  const rows = a.length;
  const cols = b.length;
  // dp[i][j] = LCS length of a[i:], b[j:].
  const dp: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (a[i] === b[j]) {
      lines.push({ type: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: "del", text: a[i] });
      i += 1;
    } else {
      lines.push({ type: "add", text: b[j] });
      j += 1;
    }
  }
  while (i < rows) lines.push({ type: "del", text: a[i++] });
  while (j < cols) lines.push({ type: "add", text: b[j++] });
  return lines;
}

/**
 * Human metadata for one version row in the history list (UI-ADR-12):
 * version, origin, timestamp (server `created_at` when served), change
 * summary — text, never color alone. Falls back safely on pre-change
 * servers that omit `change_summary`/`created_at`.
 */
export function describeVersionRow(version: ArtifactVersionInfo): {
  label: string;
  originLabel: string;
  timestampLabel: string;
  summaryLabel: string;
} {
  const origin = version.origin === "writer" ? "you" : version.origin === "agent" ? "agent" : version.origin ?? "unknown origin";
  let timestamp = "timestamp not reported";
  if (typeof version.created_at === "string" && version.created_at.trim()) {
    const parsed = new Date(version.created_at);
    timestamp = Number.isNaN(parsed.getTime()) ? version.created_at : parsed.toLocaleString();
  }
  const summary = version.change_summary?.trim();
  return {
    label: `v${version.version_number}`,
    originLabel: origin,
    timestampLabel: timestamp,
    summaryLabel: summary || "No change note recorded",
  };
}

/* ------------------------------------------------- edit form <-> content */

/** One field of the pencil-edit form (DESIGN_SPEC §3.19 field-structured). */
export interface EditField {
  /** Top-level content key; `parent.child` for flattened scalar objects. */
  key: string;
  label: string;
  /** "text" = raw string seed; "json" = pretty-printed structure seed. */
  kind: "text" | "json";
  seed: string;
}

function isPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** True when every entry of a plain object is a primitive (brief-fields style). */
function isScalarOnlyObject(value: unknown): value is Record<string, unknown> {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every(isPrimitive)
  );
}

/**
 * Seed the editable form from the accepted content object: one field per
 * top-level key, flattening scalar-only objects (the brief's fields) into
 * one input per field so brief/plan/canon documents render field-structured
 * (§3.19). Arrays/nested structures stay structured JSON textareas — the
 * document round-trips without loss.
 */
export function seedEditFields(content: Record<string, unknown>): EditField[] {
  const fields: EditField[] = [];
  for (const [key, value] of Object.entries(content)) {
    if (typeof value === "string") {
      fields.push({ key, label: humanizeIdentifier(key), kind: "text", seed: value });
    } else if (isScalarOnlyObject(value)) {
      for (const [childKey, childValue] of Object.entries(value)) {
        fields.push({
          key: `${key}.${childKey}`,
          label: `${humanizeIdentifier(key)} — ${humanizeIdentifier(childKey)}`,
          kind: "text",
          seed: childValue === null ? "" : String(childValue),
        });
      }
    } else {
      fields.push({
        key,
        label: humanizeIdentifier(key),
        kind: "json",
        seed: JSON.stringify(value, null, 2),
      });
    }
  }
  return fields;
}

/** Keep untouched primitive seeds as their original JSON literal values. */
function seedAsLiteral(seed: string): string | number | boolean | null {
  if (/^-?\d+(\.\d+)?$/.test(seed.trim()) && Number.isFinite(Number(seed))) return Number(seed);
  if (seed === "true") return true;
  if (seed === "false") return false;
  if (seed === "null" || seed.trim() === "") return null;
  return seed;
}

/** Coerce an edited text back to the seeded primitive type where possible. */
function coercePrimitive(text: string, seed: string): string | number | boolean | null {
  if (text === seed) return seedAsLiteral(seed);
  if (/^-?\d+(\.\d+)?$/.test(seed.trim()) && Number.isFinite(Number(seed))) {
    const asNumber = Number(text.trim());
    return Number.isFinite(asNumber) ? asNumber : text;
  }
  if (seed === "true" || seed === "false") {
    if (text.trim() === "true") return true;
    if (text.trim() === "false") return false;
    return text;
  }
  if (seed.trim() === "" || seed === "null") return text === "" ? null : text;
  return text;
}

/**
 * Reassemble the document from the edited fields. Returns the serialized
 * content or per-field JSON parse errors — an invalid structure blocks the
 * save instead of corrupting the document (§3.19 `error` state: the form
 * still holds the content, retry).
 */
export function assembleEditedContent(
  content: Record<string, unknown>,
  values: Readonly<Record<string, string>>
): { content: string | null; errors: Record<string, string> } {
  const assembled: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of seedEditFields(content)) {
    const text = values[field.key] ?? field.seed;
    if (field.kind === "json") {
      try {
        assembled[field.key] = JSON.parse(text);
      } catch {
        errors[field.key] =
          "This must be valid JSON (arrays/objects are edited as structured JSON). Fix it to save — your text is kept.";
        continue;
      }
      continue;
    }
    const dot = field.key.indexOf(".");
    if (dot < 0) {
      assembled[field.key] = text;
      continue;
    }
    const parent = field.key.slice(0, dot);
    const child = field.key.slice(dot + 1);
    const bucket =
      assembled[parent] && typeof assembled[parent] === "object" && !Array.isArray(assembled[parent])
        ? (assembled[parent] as Record<string, unknown>)
        : {};
    bucket[child] = coercePrimitive(text, field.seed);
    assembled[parent] = bucket;
  }
  return { content: Object.keys(errors).length > 0 ? null : JSON.stringify(assembled), errors };
}

/** Result of one accept write. */
export interface AcceptedArtifactWrite {
  artifact: Artifact;
  version: ArtifactVersionCreated;
}

/**
 * Accept (UI-ADR-4, REQ-033): find-or-create the novel's artifact for `kind`
 * (the create endpoint is not an upsert), then write the serialized candidate
 * as a new version with `origin` provenance, `provisional` approval status and
 * `{ run_id, stage_type }` source context — the stage tag lets the two
 * `story_editor` stages gate independently (ARCHITECTURE §4.7.3). Changes no
 * stage status.
 */
export async function persistAcceptedArtifact(
  novelId: number,
  kind: ArtifactKind | string,
  content: string,
  runId: string | null,
  accessToken: string,
  origin: "agent" | "writer" = "agent",
  stageType?: string | null
): Promise<AcceptedArtifactWrite> {
  const artifacts = await listArtifacts(novelId, accessToken);
  const existing = artifacts.find((item) => item.kind === kind);
  const artifact = existing ?? (await createArtifact(novelId, kind, accessToken));
  const version = await createArtifactVersion(
    artifact.id,
    {
      content,
      origin,
      approval_status: "provisional",
      source_context: {
        ...(runId ? { run_id: runId } : {}),
        ...(stageType ? { stage_type: stageType } : {}),
      },
    },
    accessToken
  );
  return { artifact, version };
}

/** Accepted artifact read back for panel rehydration (UI-ADR-5). */
export interface RehydratedArtifact {
  artifact: Artifact;
  version: ArtifactVersionInfo;
  /** Parsed JSON object of the version content; null when the server does not
   * return readable content (pre-accept-persist build) or it isn't JSON. */
  content: Record<string, unknown> | null;
}

/**
 * Rehydrate the author's accepted work for a kind (UI-ADR-5): locate the
 * novel's artifact of `kind`, then take the newest version that carries
 * `content` so a reload renders the accepted brief/canon/plan instead of an
 * empty panel. Returns null when nothing has been accepted yet.
 */
export async function getAcceptedArtifact(
  novelId: number,
  kind: ArtifactKind | string,
  accessToken: string
): Promise<RehydratedArtifact | null> {
  const artifacts = await listArtifacts(novelId, accessToken);
  const artifact = artifacts.find((item) => item.kind === kind);
  if (!artifact || !(artifact.current_version_number > 0)) return null;
  const versions = await getArtifactVersions(artifact.id, accessToken);
  if (versions.length === 0) return null;
  const readable = versions.filter(
    (version) => typeof version.content === "string" && version.content.trim() !== ""
  );
  const pool = readable.length > 0 ? readable : versions;
  const latest = pool.reduce(
    (best, version) => (version.version_number >= best.version_number ? version : best),
    pool[0]
  );
  let parsed: Record<string, unknown> | null = null;
  if (typeof latest.content === "string" && latest.content.trim()) {
    try {
      const value = JSON.parse(latest.content);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      // Not JSON — the caller shows a saved-but-unreadable note instead.
    }
  }
  return { artifact, version: latest, content: parsed };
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
