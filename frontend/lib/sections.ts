/**
 * Story Studio section model (DESIGN_SPEC §3.12, ARCHITECTURE §4.7.1,
 * ADR-017 / UI-ADR-6).
 *
 * A single `?section=` key selects what the center work panel shows. Keys are
 * `<kind>:<id>`:
 *
 * - `stage:{stage_type}`     — StageAgentPanel / final_checks record form
 * - `chapter:{chapter_id}`   — ChapterEditor (also the draft/review target)
 * - `character:{character_id}` — CharacterRecordView
 * - `creature:{creature_id}`   — CreatureRecordView
 * - `canon:{record_id}`        — CanonRecordView
 *
 * This module is pure (no React, no fetch) so the selection model is unit
 * testable under `node --test` and shared by the shell, nav and tests.
 */
import type { CanonRecordOut, CharacterOut, ChapterOut, CreatureOut, RecordStatus, Stage } from "./api";

export type SectionKind = "stage" | "chapter" | "character" | "creature" | "canon";

export const SECTION_KINDS: readonly SectionKind[] = [
  "stage",
  "chapter",
  "character",
  "creature",
  "canon",
];

export interface Section {
  kind: SectionKind;
  /** `stage_type` for stages; numeric id (as string) for records. */
  id: string;
}

/** Build the `?section=` key for a section. */
export function sectionKey(section: Section): string {
  return `${section.kind}:${section.id}`;
}

/**
 * Parse a `?section=` value. Returns null for anything malformed or unknown
 * so callers can fall back to the default selection instead of rendering an
 * empty center panel.
 */
export function parseSection(value: string | null | undefined): Section | null {
  if (!value) return null;
  const separator = value.indexOf(":");
  if (separator <= 0 || separator === value.length - 1) return null;
  const kind = value.slice(0, separator) as SectionKind;
  if (!SECTION_KINDS.includes(kind)) return null;
  const id = value.slice(separator + 1);
  if (kind === "stage") return { kind, id };
  if (!/^\d+$/.test(id)) return null; // record ids are numeric
  return { kind, id };
}

/**
 * Default selection when the URL carries no valid `?section=`: the first
 * `in_progress` stage, else the first `needs_review` stage, else the first
 * open (unlocked) stage, else stage 1 (mirrors `StageRail.pickInitialStage`,
 * DESIGN_SPEC §3.12 / ARCHITECTURE §4.7.1).
 */
export function defaultSection(stages: Stage[]): Section | null {
  const ordered = [...stages].sort((a, b) => a.position - b.position);
  const inProgress = ordered.find((s) => s.status === "in_progress");
  const needsReview = ordered.find((s) => s.status === "needs_review");
  const open = ordered.find((s) => s.status !== "approved" && s.status !== "locked");
  const stage = inProgress ?? needsReview ?? open ?? ordered[0];
  return stage ? { kind: "stage", id: stage.stage_type } : null;
}

/** Stages whose runs target one chapter (DESIGN_SPEC §3.15, REQ-040/041). */
export const CHAPTER_SCOPED_STAGES: readonly string[] = [
  "draft",
  "structural_review",
  "editorial_passes",
];

export function isChapterScopedStage(stageType: string): boolean {
  return CHAPTER_SCOPED_STAGES.includes(stageType);
}

/**
 * The chapter a draft/review run should target (§3.15): the chapter the author
 * last selected in the left nav wins; otherwise the first undrafted slot;
 * otherwise the first chapter; otherwise null (no slots yet).
 */
export function pickInitialChapter(
  chapters: ChapterOut[],
  selectedChapterId: number | null | undefined
): ChapterOut | null {
  const ordered = [...chapters].sort((a, b) => a.chapter_number - b.chapter_number);
  if (selectedChapterId !== null && selectedChapterId !== undefined) {
    const focused = ordered.find((chapter) => chapter.id === selectedChapterId);
    if (focused) return focused;
  }
  const undrafted = ordered.find((chapter) => !chapter.content?.trim());
  return undrafted ?? ordered[0] ?? null;
}

/** Chapters in slot order, for the nav list and the target selector. */
export function orderedChapters(chapters: ChapterOut[]): ChapterOut[] {
  return [...chapters].sort((a, b) => a.chapter_number - b.chapter_number);
}

/** Human label for a chapter's derived server-side status. */
export const CHAPTER_STATUS_LABELS: Record<string, string> = {
  planned: "Planned",
  empty: "Empty",
  drafted: "Drafted",
  needs_review: "Needs review",
  approved: "Approved",
};

/**
 * The chapter slot a draft result should persist into (§3.15). Drafted content
 * with no `status` from an older server is inferred from `content` only for
 * display; the derived label itself stays server-owned.
 */
export function chapterStatusLabel(chapter: ChapterOut): string {
  if (chapter.status) return CHAPTER_STATUS_LABELS[chapter.status] ?? chapter.status;
  return chapter.content?.trim() ? "Drafted" : "Empty";
}

/** Canon record types offered in the manual-create Select (ARCHITECTURE §4.7.5). */
export const CANON_RECORD_TYPES: readonly string[] = [
  "place",
  "faction",
  "magic_rule",
  "timeline_event",
  "terminology",
  "relationship",
  "knowledge",
];

/** Group canon records by type for the World & Cast nav section (§3.16). */
export function groupCanonByType(
  records: CanonRecordOut[]
): { recordType: string; records: CanonRecordOut[] }[] {
  const groups = new Map<string, CanonRecordOut[]>();
  for (const record of records) {
    const key = record.record_type || "other";
    const bucket = groups.get(key);
    if (bucket) bucket.push(record);
    else groups.set(key, [record]);
  }
  return [...groups.entries()].map(([recordType, items]) => ({ recordType, records: items }));
}

/** Presentational labels for stage statuses (text badge, never color alone). */
export const STAGE_SECTION_TITLES = {
  stages: "Story Studio",
  chapters: "Chapters",
  characters: "Characters",
  creatures: "Creatures",
  canon: "World & Cast",
} as const;

/* --------------------------------------------------------------------------
 * World & Cast overview model (DESIGN_SPEC §3.18, UI-ADR-14, ADR-022,
 * REQ-049). Selecting the `world_and_cast` stage shows this overview IN
 * ADDITION to the agent panel. The model is derived purely from the
 * already-fetched `GET /novels/{id}` detail — zero fetches, zero runs on
 * selection (REQ-031) — and every row carries the `?section=` key of its
 * detail view so the links stay shell-routable (REQ-037/042).
 * ------------------------------------------------------------------------ */

/** One overview row: name / type / status / content preview → detail link. */
export interface WorldCastOverviewRow {
  kind: "character" | "creature" | "canon";
  /** Numeric record id (as the `?section=` id part). */
  id: number;
  name: string;
  /** Role (characters), species (creatures), record_type (canon). */
  type: string | null;
  status: RecordStatus | null;
  /** Truncated first-line content preview; null when the body is empty. */
  preview: string | null;
}

/** The three overview blocks with canon grouped by record type (§3.16). */
export interface WorldCastOverviewModel {
  characters: WorldCastOverviewRow[];
  creatures: WorldCastOverviewRow[];
  canonGroups: { recordType: string; rows: WorldCastOverviewRow[] }[];
  /** Total rows across the blocks — drives the all-empty state copy. */
  total: number;
}

/**
 * First non-empty line of a record body, truncated to `maxChars` with an
 * ellipsis — the overview preview (§3.18 "truncated first line/snippet").
 */
export function firstLinePreview(value: string | null | undefined, maxChars = 120): string | null {
  if (typeof value !== "string") return null;
  const line = value
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

/**
 * Build the overview model from the novel detail's typed record lists.
 * Missing/absent lists degrade to empty blocks (REQ-043 empty states) —
 * this function never fetches and never starts a run.
 */
export function buildWorldCastOverview(detail: {
  characters?: CharacterOut[] | null;
  creatures?: CreatureOut[] | null;
  canon_records?: CanonRecordOut[] | null;
}): WorldCastOverviewModel {
  const characters: WorldCastOverviewRow[] = (detail.characters ?? []).map((character) => ({
    kind: "character",
    id: character.id,
    name: character.name,
    type: character.role?.trim() || null,
    status: character.status ?? null,
    preview:
      firstLinePreview(character.backstory) ??
      firstLinePreview(character.arc_summary) ??
      firstLinePreview(character.personality),
  }));
  const creatures: WorldCastOverviewRow[] = (detail.creatures ?? []).map((creature) => ({
    kind: "creature",
    id: creature.id,
    name: creature.name,
    type: creature.species_type?.trim() || null,
    status: creature.status ?? null,
    preview:
      firstLinePreview(creature.lore_description) ??
      firstLinePreview(creature.ecology) ??
      firstLinePreview(creature.magical_traits),
  }));
  const canonRows: WorldCastOverviewRow[] = (detail.canon_records ?? []).map((record) => ({
    kind: "canon",
    id: record.id,
    name: record.name,
    type: record.record_type?.trim() || null,
    status: record.status ?? null,
    preview: firstLinePreview(record.content),
  }));
  const groupedByType = groupCanonByType(
    canonRows.map((row) => ({ ...row, record_type: row.type ?? "" }))
  );
  const canonGroups = groupedByType.map((group) => ({
    recordType: group.recordType,
    rows: group.records.map((item) => canonRows.find((row) => row.id === item.id) ?? null)
      .filter((row): row is WorldCastOverviewRow => row !== null),
  }));
  return {
    characters,
    creatures,
    canonGroups,
    total: characters.length + creatures.length + canonRows.length,
  };
}
