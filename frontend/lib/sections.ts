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
import type { CanonRecordOut, ChapterOut, Stage } from "./api";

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
