"use client";

/**
 * NovelStudioShell — the Story Studio two-panel shell
 * (DESIGN_SPEC §3.12 + §3.17, ARCHITECTURE §4.7.1, ADR-017/018, UI-ADR-6,
 * REQ-037).
 *
 * Left panel: a shadcn `Sidebar` block holding the five section groups —
 * the 8 stages (status badge + served agent label), Chapters (derived
 * per-chapter status), Characters, Creatures and World & Cast (canon,
 * grouped by record type). Center panel: a single `SidebarInset` `<main>`
 * that renders ONLY the selected section's view — never a stacked
 * navigation list (UI-ADR-6).
 *
 * Selection lives in the `?section=` URL query (`stage:{type}` /
 * `chapter:{id}` / `character:{id}` / `creature:{id}` / `canon:{id}`),
 * owned here via `useRouter`/`useSearchParams` behind a `<Suspense>`
 * boundary; shallow `router.replace` navigations survive reload and are
 * shareable (ADR-017). With no valid query the shell defaults to the first
 * `in_progress`/`needs_review` stage, else stage 1 (`defaultSection`,
 * mirrors `StageRail.pickInitialStage`).
 *
 * No run starts from navigation: this module never calls the agent-runs POST
 * (REQ-031/039). Content records get empty states with inline Add actions
 * and manual create/edit dialogs (REQ-043). Selecting the `world_and_cast`
 * stage additionally shows the World & Cast overview above the agent panel
 * (§3.18 / UI-ADR-14 / REQ-049) — a zero-run read of the same detail.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabaseClient";
import {
  getNovel,
  getStages,
  agentDisplayName,
  chapterSectionVisible,
  humanizeIdentifier,
  type NovelDetail,
  type Stage,
} from "@/lib/api";
import {
  defaultSection,
  chapterStatusLabel,
  groupCanonByType,
  orderedChapters,
  parseSection,
  sectionKey,
  type Section,
} from "@/lib/sections";
import {
  Badge,
} from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import StageAgentPanel, { stageLabel, stageStatusVisual } from "./StageAgentPanel";
import WorldCastOverview from "./WorldCastOverview";
import ChapterEditor, { AddChapterDialog } from "./ChapterEditor";
import {
  AddCanonDialog,
  AddCharacterDialog,
  AddCreatureDialog,
  CanonRecordView,
  CharacterRecordView,
  CreatureRecordView,
  SectionEmptyState,
} from "./ContentRecords";
import ExportButtons from "./ExportButtons";

const NOVEL_ID = (id: number) => `/novels/${id}`;

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

/* ---------------------------------------------------------------- shell */

export interface NovelStudioShellProps {
  novel: NovelDetail;
  /** Stages from the server fetch (may be null when it failed). */
  initialStages: Stage[] | null;
}

/**
 * Public entry: `useSearchParams` needs a Suspense boundary (Next 14 CSR
 * bailout rule) — the shell's inner component reads the query below it.
 */
export default function NovelStudioShell(props: NovelStudioShellProps) {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-[60vh] items-center justify-center">
          <Skeleton className="h-8 w-64" />
        </div>
      }
    >
      <StudioShell {...props} />
    </React.Suspense>
  );
}

type AddTarget = "chapter" | "character" | "creature" | "canon" | null;

function StudioShell({ novel, initialStages }: NovelStudioShellProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const novelId = novel.id;

  const [stages, setStages] = React.useState<Stage[] | null>(initialStages);
  const [stagesError, setStagesError] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<NovelDetail>(novel);
  const [addTarget, setAddTarget] = React.useState<AddTarget>(null);
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  // The chapter the author last focused in the nav — draft/review stage runs
  // target it by default (DESIGN_SPEC §3.15).
  const [focusedChapterId, setFocusedChapterId] = React.useState<number | null>(() => {
    const parsed = parseSection(searchParams.get("section"));
    return parsed?.kind === "chapter" ? Number(parsed.id) : null;
  });

  const refreshStages = React.useCallback(async () => {
    try {
      const token = await getAccessToken();
      const data = await getStages(novelId, token);
      setStages([...data].sort((a, b) => a.position - b.position));
      setStagesError(null);
    } catch (err) {
      setStagesError(
        err instanceof Error ? err.message : "Failed to load workflow stages."
      );
    }
  }, [novelId]);

  const refreshDetail = React.useCallback(async () => {
    try {
      const token = await getAccessToken();
      setDetail(await getNovel(novelId, token));
    } catch {
      // Best-effort refresh: a failed records re-read must not blank the panel.
    }
  }, [novelId]);

  // StageAgentPanel calls `onStagesChanged` after every Accept (its persisted
  // candidate may complete a stage artifact). Canon/plan Accepts additionally
  // materialize typed rows server-side (ADR-014/015: Chapter slots,
  // Character/Creature/CanonRecord), so re-read the novel detail here too —
  // newly accepted records then appear in the left nav without a manual
  // reload (REQ-042/043).
  const refreshStagesAndDetail = React.useCallback(async () => {
    await Promise.all([refreshStages(), refreshDetail()]);
  }, [refreshStages, refreshDetail]);

  const ordered = React.useMemo(
    () => (stages ? [...stages].sort((a, b) => a.position - b.position) : null),
    [stages]
  );
  const chapters = React.useMemo(() => orderedChapters(detail.chapters ?? []), [detail]);
  const canonGroups = React.useMemo(() => groupCanonByType(detail.canon_records ?? []), [detail]);

  const querySection = parseSection(searchParams.get("section"));
  const effective = querySection ?? defaultSection(ordered ?? []);
  const currentKey = effective ? sectionKey(effective) : null;

  // Chapter-section gating (T-057 fix 2): the Chapters nav group and its
  // center "Add chapter" empty state appear only once chapter slots exist or
  // the author has reached story_design/draft or later. During Creative Brief
  // and World & Cast with no chapters, the whole section is hidden.
  const currentStageType =
    effective && effective.kind === "stage" ? effective.id : null;
  const showChapters = chapterSectionVisible(chapters.length, currentStageType);

  // Normalize the URL: missing/unknown `?section=` becomes the default key
  // (shallow replace — no server re-render, no progress-bar flash).
  React.useEffect(() => {
    if (currentKey && searchParams.get("section") !== currentKey) {
      router.replace(`${NOVEL_ID(novelId)}?section=${encodeURIComponent(currentKey)}`, {
        scroll: false,
      });
    }
  }, [currentKey, searchParams, router, novelId]);

  // Selection changes move focus to the center panel heading (§3.12), and the
  // heading is announced via aria-live. Skip the initial mount.
  const centerHeadingRef = React.useRef<HTMLHeadingElement>(null);
  const mountedRef = React.useRef(false);
  React.useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    centerHeadingRef.current?.focus();
  }, [currentKey]);

  const selectSection = React.useCallback(
    (section: Section) => {
      if (section.kind === "chapter") setFocusedChapterId(Number(section.id));
      router.replace(`${NOVEL_ID(novelId)}?section=${encodeURIComponent(sectionKey(section))}`, {
        scroll: false,
      });
    },
    [router, novelId]
  );

  const dropSection = React.useCallback(() => {
    const fallback = defaultSection(ordered ?? []);
    router.replace(
      `${NOVEL_ID(novelId)}?section=${encodeURIComponent(fallback ? sectionKey(fallback) : "stage:")}`,
      { scroll: false }
    );
  }, [ordered, router, novelId]);

  // Keyboard-first jump to any section (shadcn `Command`, REQ-043).
  React.useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);

  /** Roving arrow-key focus inside a nav list (§3.12 accessibility). */
  const listKeydown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const links = Array.from(
      event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-section-link]")
    );
    if (links.length === 0) return;
    const index = links.findIndex((link) => link === document.activeElement);
    event.preventDefault();
    let next = index;
    if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % links.length;
    else if (event.key === "ArrowUp") next = index < 0 ? links.length - 1 : (index - 1 + links.length) % links.length;
    else if (event.key === "Home") next = 0;
    else next = links.length - 1;
    links[next]?.focus();
  };

  /* ------------------------------------------------------- center view */

  const centerSection = React.useMemo<{ title: string; body: React.ReactNode } | null>(() => {
    if (!effective) {
      return {
        title: "Story Studio",
        body:
          ordered === null && !stagesError ? (
            <div className="space-y-2">
              <Skeleton className="h-8 w-1/2" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : (
            <p role="alert" className="text-sm text-red-700">
              {stagesError ??
                "This novel has no workflow stages yet. Refresh the page to retry."}
            </p>
          ),
      };
    }
    if (effective.kind === "stage") {
      const stage = ordered?.find((item) => item.stage_type === effective.id) ?? null;
      if (!stage) {
        return {
          title: "Stage",
          body: <Skeleton className="h-40 w-full" />,
        };
      }
      return {
        title: stageLabel(stage),
        body: (
          <>
            {/* World & Cast overview (DESIGN_SPEC §3.18, UI-ADR-14, REQ-049):
                selecting `world_and_cast` shows the three-list canon overview
                ABOVE the agent panel — in addition to, never instead of, the
                world_and_cast_builder Propose/Ask controls. Pure read of the
                already-fetched novel detail: no fetch, no run, on selection
                (REQ-031). */}
            {stage.stage_type === "world_and_cast" && (
              <div className="mb-4">
                <WorldCastOverview
                  novelId={novelId}
                  detail={detail}
                  onSelect={selectSection}
                  onAdd={(target) => setAddTarget(target)}
                />
              </div>
            )}
            <StageAgentPanel
              key={stage.stage_type}
              novelId={novelId}
              stage={stage}
              stages={ordered ?? [stage]}
              onStagesChanged={refreshStagesAndDetail}
              chapters={chapters}
              focusedChapterId={focusedChapterId}
              onChaptersChanged={refreshDetail}
            />
          </>
        ),
      };
    }
    if (effective.kind === "chapter") {
      const chapter = chapters.find((item) => item.id === Number(effective.id)) ?? null;
      if (!chapter) {
        return {
          title: "Chapter",
          body: (
            <p className="text-sm text-muted-foreground" role="status">
              This chapter no longer exists. Pick another chapter, or add one with “Add
              chapter”.
            </p>
          ),
        };
      }
      return {
        title: `Chapter ${chapter.chapter_number}${chapter.title ? `: ${chapter.title}` : ""}`,
        body: (
          <ChapterEditor
            novelId={novelId}
            chapter={chapter}
            onChanged={refreshDetail}
            onDeleted={dropSection}
          />
        ),
      };
    }
    if (effective.kind === "character") {
      const record = (detail.characters ?? []).find((item) => item.id === Number(effective.id));
      return {
        title: record?.name ?? "Character",
        body: record ? (
          <CharacterRecordView
            novelId={novelId}
            character={record}
            onChanged={refreshDetail}
            onDeleted={dropSection}
          />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            No characters yet — run World and Cast, or add one manually.
          </p>
        ),
      };
    }
    if (effective.kind === "creature") {
      const record = (detail.creatures ?? []).find((item) => item.id === Number(effective.id));
      return {
        title: record?.name ?? "Creature",
        body: record ? (
          <CreatureRecordView
            novelId={novelId}
            creature={record}
            onChanged={refreshDetail}
            onDeleted={dropSection}
          />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            No creatures yet — run World and Cast, or add one manually.
          </p>
        ),
      };
    }
    const record = (detail.canon_records ?? []).find((item) => item.id === Number(effective.id));
    if (effective.kind === "canon") {
      return {
        title: record?.name ?? "Canon record",
        body: record ? (
          <CanonRecordView
            novelId={novelId}
            record={record}
            onChanged={refreshDetail}
            onDeleted={dropSection}
          />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            No canon records yet — run World and Cast, or add one manually.
          </p>
        ),
      };
    }
    return { title: "Story Studio", body: null };
  }, [
    effective,
    ordered,
    stagesError,
    novelId,
    chapters,
    focusedChapterId,
    detail,
    refreshStagesAndDetail,
    refreshDetail,
    dropSection,
    selectSection,
  ]);

  /* ------------------------------------------------------------ render */

  return (
    <SidebarProvider className="min-h-0">
      <Sidebar collapsible="offcanvas" className="top-0 h-svh">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild>
                <Link href="/novels" aria-label="Back to My Novels">
                  <span className="truncate text-xs text-muted-foreground">
                    &larr; My Novels
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <div className="px-2">
            <p className="truncate text-sm font-semibold">{detail.title}</p>
            <div className="mt-1 flex flex-wrap gap-1 text-xs text-muted-foreground">
              {detail.genre && <Badge variant="outline">{detail.genre}</Badge>}
              {detail.tone && <Badge variant="outline">{detail.tone}</Badge>}
              <Badge variant="outline">
                {chapters.length} chapter{chapters.length === 1 ? "" : "s"}
              </Badge>
            </div>
          </div>
        </SidebarHeader>

        <SidebarContent aria-label="Story sections">
          {/* ---- Stages ---- */}
          <SidebarGroup>
            <SidebarGroupLabel>Story Studio</SidebarGroupLabel>
            <SidebarGroupAction
              aria-label="Jump to a section (opens the command palette)"
              title="Search sections (Ctrl/⌘ K)"
              onClick={() => setPaletteOpen(true)}
            >
              {/* Decorative trigger; CommandDialog is keyboard-first. */}
              <span aria-hidden="true">⌘K</span>
            </SidebarGroupAction>
            <SidebarGroupContent>
              {ordered === null && !stagesError && (
                <SidebarMenu aria-label="Workflow stages">
                  {Array.from({ length: 8 }).map((_, index) => (
                    <SidebarMenuItem key={index}>
                      <SidebarMenuSkeleton />
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              )}
              {stagesError && ordered === null && (
                <p role="alert" className="px-2 text-xs text-red-700">
                  {stagesError}
                </p>
              )}
              {ordered !== null && (
                <SidebarMenu aria-label="Workflow stages" onKeyDown={listKeydown}>
                  {ordered.map((stage) => {
                    const visual = stageStatusVisual(stage.status);
                    const isActive =
                      effective?.kind === "stage" && effective.id === stage.stage_type;
                    const agentText =
                      typeof stage.agent_id === "string"
                        ? `Agent: ${agentDisplayName(stage.agent_id)}${
                            stage.modes && stage.modes.length > 0
                              ? ` · ${stage.modes.length} modes`
                              : ""
                          }`
                        : stage.agent_id === null
                          ? "Author-only gate — no agent"
                          : null;
                    return (
                      <SidebarMenuItem key={stage.stage_type}>
                        <SidebarMenuButton
                          asChild
                          isActive={isActive}
                          tooltip={stageLabel(stage)}
                        >
                          <a
                            href={`${NOVEL_ID(novelId)}?section=stage:${stage.stage_type}`}
                            data-section-link
                            aria-current={isActive ? "step" : undefined}
                            onClick={(event) => {
                              event.preventDefault();
                              selectSection({ kind: "stage", id: stage.stage_type });
                            }}
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-sm font-medium">
                                {stage.position + 1}. {stageLabel(stage)}
                              </span>
                              {agentText && (
                                <span className="truncate text-xs text-muted-foreground">
                                  {agentText}
                                </span>
                              )}
                            </span>
                          </a>
                        </SidebarMenuButton>
                        <SidebarMenuBadge aria-label={`Status: ${visual.label}`}>
                          {visual.label}
                        </SidebarMenuBadge>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              )}
            </SidebarGroupContent>
          </SidebarGroup>

          {/* ---- Chapters (hidden until slots exist or story_design/later) ---- */}
          {showChapters && (
            <SidebarGroup>
              <SidebarGroupLabel>Chapters</SidebarGroupLabel>
              <SidebarGroupAction
                aria-label="Add chapter slot"
                title="Add chapter slot"
                onClick={() => setAddTarget("chapter")}
              >
                <span aria-hidden="true">+</span>
              </SidebarGroupAction>
              <SidebarGroupContent>
                {chapters.length === 0 ? (
                  <p className="px-2 text-xs text-muted-foreground">
                    No chapters yet — run the Story Architect or add one manually.
                  </p>
                ) : (
                  <SidebarMenu aria-label="Chapters" onKeyDown={listKeydown}>
                    {chapters.map((chapter) => {
                      const isActive =
                        effective?.kind === "chapter" && effective.id === String(chapter.id);
                      return (
                        <SidebarMenuItem key={chapter.id}>
                          <SidebarMenuButton
                            asChild
                            isActive={isActive}
                            tooltip={`Chapter ${chapter.chapter_number}`}
                          >
                            <a
                              href={`${NOVEL_ID(novelId)}?section=chapter:${chapter.id}`}
                              data-section-link
                              aria-current={isActive ? "page" : undefined}
                              onClick={(event) => {
                                event.preventDefault();
                                selectSection({ kind: "chapter", id: String(chapter.id) });
                              }}
                            >
                              <span className="truncate text-sm">
                                Ch {chapter.chapter_number}: {chapter.title || "Untitled"}
                              </span>
                            </a>
                          </SidebarMenuButton>
                          {/* Derived status label served by the backend (§4.7.4). */}
                          <SidebarMenuBadge>{chapterStatusLabel(chapter)}</SidebarMenuBadge>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                )}
              </SidebarGroupContent>
            </SidebarGroup>
          )}

          {/* ---- Characters ---- */}
          <SidebarGroup>
            <SidebarGroupLabel>Characters</SidebarGroupLabel>
            <SidebarGroupAction
              aria-label="Add character"
              title="Add character"
              onClick={() => setAddTarget("character")}
            >
              <span aria-hidden="true">+</span>
            </SidebarGroupAction>
            <SidebarGroupContent>
              {(detail.characters ?? []).length === 0 ? (
                <p className="px-2 text-xs text-muted-foreground">
                  No characters yet — run World and Cast, or add one manually.
                </p>
              ) : (
                <SidebarMenu aria-label="Characters" onKeyDown={listKeydown}>
                  {(detail.characters ?? []).map((character) => {
                    const isActive =
                      effective?.kind === "character" && effective.id === String(character.id);
                    return (
                      <SidebarMenuItem key={character.id}>
                        <SidebarMenuButton
                          asChild
                          isActive={isActive}
                          tooltip={character.name}
                        >
                          <a
                            href={`${NOVEL_ID(novelId)}?section=character:${character.id}`}
                            data-section-link
                            aria-current={isActive ? "page" : undefined}
                            onClick={(event) => {
                              event.preventDefault();
                              selectSection({ kind: "character", id: String(character.id) });
                            }}
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-sm">{character.name}</span>
                              {character.role && (
                                <span className="truncate text-xs text-muted-foreground">
                                  {character.role}
                                </span>
                              )}
                            </span>
                          </a>
                        </SidebarMenuButton>
                        {character.status && (
                          <SidebarMenuBadge>{humanizeIdentifier(character.status)}</SidebarMenuBadge>
                        )}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              )}
            </SidebarGroupContent>
          </SidebarGroup>

          {/* ---- Creatures ---- */}
          <SidebarGroup>
            <SidebarGroupLabel>Creatures</SidebarGroupLabel>
            <SidebarGroupAction
              aria-label="Add creature"
              title="Add creature"
              onClick={() => setAddTarget("creature")}
            >
              <span aria-hidden="true">+</span>
            </SidebarGroupAction>
            <SidebarGroupContent>
              {(detail.creatures ?? []).length === 0 ? (
                <p className="px-2 text-xs text-muted-foreground">
                  No creatures yet — run World and Cast, or add one manually.
                </p>
              ) : (
                <SidebarMenu aria-label="Creatures" onKeyDown={listKeydown}>
                  {(detail.creatures ?? []).map((creature) => {
                    const isActive =
                      effective?.kind === "creature" && effective.id === String(creature.id);
                    return (
                      <SidebarMenuItem key={creature.id}>
                        <SidebarMenuButton
                          asChild
                          isActive={isActive}
                          tooltip={creature.name}
                        >
                          <a
                            href={`${NOVEL_ID(novelId)}?section=creature:${creature.id}`}
                            data-section-link
                            aria-current={isActive ? "page" : undefined}
                            onClick={(event) => {
                              event.preventDefault();
                              selectSection({ kind: "creature", id: String(creature.id) });
                            }}
                          >
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate text-sm">{creature.name}</span>
                              {creature.species_type && (
                                <span className="truncate text-xs text-muted-foreground">
                                  {creature.species_type}
                                </span>
                              )}
                            </span>
                          </a>
                        </SidebarMenuButton>
                        {creature.status && (
                          <SidebarMenuBadge>{humanizeIdentifier(creature.status)}</SidebarMenuBadge>
                        )}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              )}
            </SidebarGroupContent>
          </SidebarGroup>

          {/* ---- World & Cast (canon) ---- */}
          <SidebarGroup>
            <SidebarGroupLabel>World &amp; Cast</SidebarGroupLabel>
            <SidebarGroupAction
              aria-label="Add canon record"
              title="Add canon record"
              onClick={() => setAddTarget("canon")}
            >
              <span aria-hidden="true">+</span>
            </SidebarGroupAction>
            <SidebarGroupContent>
              {canonGroups.length === 0 ? (
                <p className="px-2 text-xs text-muted-foreground">
                  No canon records yet — run World and Cast, or add one manually.
                </p>
              ) : (
                <SidebarMenu aria-label="Canon records" onKeyDown={listKeydown}>
                  {canonGroups.map((group) => (
                    <React.Fragment key={group.recordType}>
                      {group.records.map((record) => {
                        const isActive =
                          effective?.kind === "canon" && effective.id === String(record.id);
                        return (
                          <SidebarMenuItem key={record.id}>
                            <SidebarMenuButton asChild isActive={isActive} tooltip={record.name}>
                              <a
                                href={`${NOVEL_ID(novelId)}?section=canon:${record.id}`}
                                data-section-link
                                aria-current={isActive ? "page" : undefined}
                                onClick={(event) => {
                                  event.preventDefault();
                                  selectSection({ kind: "canon", id: String(record.id) });
                                }}
                              >
                                <span className="flex min-w-0 flex-col">
                                  <span className="truncate text-sm">{record.name}</span>
                                  <span className="truncate text-xs text-muted-foreground">
                                    {humanizeIdentifier(record.record_type)}
                                  </span>
                                </span>
                              </a>
                            </SidebarMenuButton>
                            {record.status && (
                              <SidebarMenuBadge>
                                {humanizeIdentifier(record.status)}
                              </SidebarMenuBadge>
                            )}
                          </SidebarMenuItem>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </SidebarMenu>
              )}
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter>
          <div className="px-2 py-1">
            <p className="mb-1 text-xs font-medium text-muted-foreground">Export</p>
            <ExportButtons
              novelId={novelId}
              hasContent={chapters.some((chapter) => !!chapter.content?.trim())}
            />
          </div>
        </SidebarFooter>
      </Sidebar>

      {/* Center work panel — the only content region (§3.12, UI-ADR-6). */}
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-background/95 px-4 py-2 backdrop-blur">
          {/* First tab stop in the center: drawer toggle on small screens. */}
          <SidebarTrigger aria-label="Toggle sections navigation" />
          <h1
            ref={centerHeadingRef}
            tabIndex={-1}
            aria-live="polite"
            className="truncate text-base font-semibold focus:outline-none"
          >
            {centerSection?.title ?? "Story Studio"}
          </h1>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => setPaletteOpen(true)}
          >
            Jump to…
          </Button>
        </header>
        <div className="min-w-0 flex-1 px-4 pb-10 pt-4">
          {centerSection?.body}

          {/* Section empty states with inline Add (never displace the center). */}
          {showChapters &&
            effective?.kind === "stage" &&
            chapters.length === 0 &&
            ordered !== null && (
              <div className="mt-4">
                <SectionEmptyState
                  label="Chapters"
                  emptyCopy="No chapters yet — run the Story Architect (Propose or Start) to generate a grid, or add a chapter slot manually."
                  addLabel="Add chapter"
                  onAdd={() => setAddTarget("chapter")}
                />
              </div>
            )}
        </div>
      </SidebarInset>

      {/* Add-record dialogs (manual CRUD, provenance="writer" server-side). */}
      <AddChapterDialog
        novelId={novelId}
        open={addTarget === "chapter"}
        onOpenChange={(open) => setAddTarget(open ? "chapter" : null)}
        onCreated={(created) => {
          void refreshDetail().then(() =>
            selectSection({ kind: "chapter", id: String(created.id) })
          );
        }}
      />
      <AddCharacterDialog
        novelId={novelId}
        open={addTarget === "character"}
        onOpenChange={(open) => setAddTarget(open ? "character" : null)}
        onCreated={() => void refreshDetail()}
      />
      <AddCreatureDialog
        novelId={novelId}
        open={addTarget === "creature"}
        onOpenChange={(open) => setAddTarget(open ? "creature" : null)}
        onCreated={() => void refreshDetail()}
      />
      <AddCanonDialog
        novelId={novelId}
        open={addTarget === "canon"}
        onOpenChange={(open) => setAddTarget(open ? "canon" : null)}
        onCreated={() => void refreshDetail()}
      />

      {/* Command palette: jump-to-section + Add menu (§3.17, REQ-043). */}
      <CommandDialog open={paletteOpen} onOpenChange={setPaletteOpen}>
        <CommandInput placeholder="Jump to a section, or add an item…" />
        <CommandList>
          <CommandEmpty>Nothing matches that.</CommandEmpty>
          <CommandGroup heading="Story Studio">
            {(ordered ?? []).map((stage) => (
              <CommandItem
                key={stage.stage_type}
                value={`${stageLabel(stage)} stage`}
                onSelect={() => {
                  selectSection({ kind: "stage", id: stage.stage_type });
                  setPaletteOpen(false);
                }}
              >
                {stageLabel(stage)}
                <Badge variant="outline" className="ml-auto">
                  {stageStatusVisual(stage.status).label}
                </Badge>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Chapters">
            {chapters.map((chapter) => (
              <CommandItem
                key={chapter.id}
                value={`chapter ${chapter.chapter_number} ${chapter.title ?? ""}`}
                onSelect={() => {
                  selectSection({ kind: "chapter", id: String(chapter.id) });
                  setPaletteOpen(false);
                }}
              >
                Ch {chapter.chapter_number}: {chapter.title || "Untitled"}
                <Badge variant="outline" className="ml-auto">
                  {chapterStatusLabel(chapter)}
                </Badge>
              </CommandItem>
            ))}
          </CommandGroup>
          {(detail.characters ?? []).length + (detail.creatures ?? []).length > 0 && (
            <>
              <CommandSeparator />
              <CommandGroup heading="Characters & Creatures">
                {(detail.characters ?? []).map((character) => (
                  <CommandItem
                    key={`c-${character.id}`}
                    value={`character ${character.name}`}
                    onSelect={() => {
                      selectSection({ kind: "character", id: String(character.id) });
                      setPaletteOpen(false);
                    }}
                  >
                    {character.name}
                  </CommandItem>
                ))}
                {(detail.creatures ?? []).map((creature) => (
                  <CommandItem
                    key={`k-${creature.id}`}
                    value={`creature ${creature.name}`}
                    onSelect={() => {
                      selectSection({ kind: "creature", id: String(creature.id) });
                      setPaletteOpen(false);
                    }}
                  >
                    {creature.name}
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
          <CommandSeparator />
          <CommandGroup heading="Add">
            <CommandItem
              value="add chapter slot"
              onSelect={() => {
                setPaletteOpen(false);
                setAddTarget("chapter");
              }}
            >
              Add chapter
            </CommandItem>
            <CommandItem
              value="add character"
              onSelect={() => {
                setPaletteOpen(false);
                setAddTarget("character");
              }}
            >
              Add character
            </CommandItem>
            <CommandItem
              value="add creature"
              onSelect={() => {
                setPaletteOpen(false);
                setAddTarget("creature");
              }}
            >
              Add creature
            </CommandItem>
            <CommandItem
              value="add canon record"
              onSelect={() => {
                setPaletteOpen(false);
                setAddTarget("canon");
              }}
            >
              Add canon record
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </SidebarProvider>
  );
}
