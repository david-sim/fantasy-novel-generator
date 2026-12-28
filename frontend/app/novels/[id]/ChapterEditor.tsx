"use client";

/**
 * Chapter editor — the center view for a `chapter:{id}` section
 * (DESIGN_SPEC §3.15, ARCHITECTURE §4.7.4, UI-ADR-9, REQ-012/040/041).
 *
 * Reads and edits one chapter slot: the manuscript content plus the plan
 * slot fields (POV, tense, word target, goal/obstacle/outcome). Edits persist
 * via `PATCH /api/novels/{id}/chapters/{chapter_id}` — the surface shows the
 * server-acknowledged `saving/saved/error` state instead of the old
 * "on this page only" note. Content is rendered as escaped text nodes (React
 * default) — story content is untrusted data, never HTML.
 */
import * as React from "react";
import { createClient } from "@/lib/supabaseClient";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { createChapter, deleteChapter, updateChapter, type ChapterOut } from "@/lib/api";
import { chapterStatusLabel } from "@/lib/sections";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

type SaveState = "idle" | "saving" | "saved" | "error";

export default function ChapterEditor({
  novelId,
  chapter,
  onChanged,
  onDeleted,
}: {
  novelId: number;
  chapter: ChapterOut;
  /** Ask the shell to re-fetch chapters (nav status + draft targets). */
  onChanged: () => void | Promise<void>;
  /** Chapter was deleted — the shell drops the selection. */
  onDeleted: () => void;
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const [title, setTitle] = React.useState(chapter.title ?? "");
  const [content, setContent] = React.useState(chapter.content ?? "");
  const [goal, setGoal] = React.useState(chapter.goal ?? "");
  const [obstacle, setObstacle] = React.useState(chapter.obstacle ?? "");
  const [outcome, setOutcome] = React.useState(chapter.outcome ?? "");
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const dirty =
    title !== (chapter.title ?? "") ||
    content !== (chapter.content ?? "") ||
    goal !== (chapter.goal ?? "") ||
    obstacle !== (chapter.obstacle ?? "") ||
    outcome !== (chapter.outcome ?? "");

  // Resync when the server copy changes (e.g. a draft Insert persisted).
  React.useEffect(() => {
    setTitle(chapter.title ?? "");
    setContent(chapter.content ?? "");
    setGoal(chapter.goal ?? "");
    setObstacle(chapter.obstacle ?? "");
    setOutcome(chapter.outcome ?? "");
    setSaveState("idle");
    headingRef.current?.focus();
  }, [chapter]);

  async function handleSave() {
    setSaveState("saving");
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await updateChapter(
        novelId,
        chapter.id,
        {
          title: title.trim() || null,
          content,
          goal: goal.trim() || null,
          obstacle: obstacle.trim() || null,
          outcome: outcome.trim() || null,
        },
        token
      );
      setSaveState("saved");
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to save the chapter.");
    }
  }

  async function handleDelete() {
    try {
      const token = await getAccessToken();
      await deleteChapter(novelId, chapter.id, token);
      onDeleted();
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete the chapter.");
    }
  }



  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  return (
    <div className="space-y-3">
      <section
        aria-labelledby="chapter-editor-heading"
        className="rounded-lg border bg-card p-4 text-card-foreground"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="chapter-editor-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold leading-tight focus:outline-none"
          >
            Chapter {chapter.chapter_number}
            {title ? `: ${title}` : ""}
          </h2>
          {/* Derived status served by the backend — the UI renders, never
              computes (ARCHITECTURE §4.7.4). */}
          <Badge variant="secondary">{chapterStatusLabel(chapter)}</Badge>
        </div>
        {typeof chapter.pov === "string" && chapter.pov ? (
          <p className="mt-1 text-xs text-muted-foreground">
            POV: {chapter.pov}
            {chapter.tense ? ` · Tense: ${chapter.tense}` : ""}
            {chapter.word_count_target ? ` · Target: ${chapter.word_count_target} words` : ""}
          </p>
        ) : null}

        <div aria-live="polite" className="contents">
          {saveState === "saved" && (
            <p className="mt-2 text-sm text-green-700">Saved to your novel on the server.</p>
          )}
          {saveState === "error" && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {errorMessage ?? "Failed to save the chapter."}
            </p>
          )}
        </div>

        <div className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="chapter-title">Chapter title</Label>
            <Input
              id="chapter-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Untitled chapter"
            />
          </div>

          {(chapter.goal !== undefined || chapter.status === "planned" || !content.trim()) && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="chapter-goal">Goal</Label>
                <Textarea id="chapter-goal" rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="chapter-obstacle">Obstacle</Label>
                <Textarea
                  id="chapter-obstacle"
                  rows={2}
                  value={obstacle}
                  onChange={(e) => setObstacle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="chapter-outcome">Outcome</Label>
                <Textarea
                  id="chapter-outcome"
                  rows={2}
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="chapter-content">Manuscript</Label>
            {!content.trim() && (
              <p id="chapter-content-help" className="text-xs text-muted-foreground">
                This chapter is empty — use Draft on the Draft stage (select it in Story Studio)
                or write it yourself here.
              </p>
            )}
            <Textarea
              id="chapter-content"
              aria-describedby={!content.trim() ? "chapter-content-help" : undefined}
              rows={16}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="Your manuscript for this chapter…"
              className="whitespace-pre-wrap font-serif leading-relaxed"
            />
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {wordCount.toLocaleString()} words
              {chapter.word_count_target ? ` of ${chapter.word_count_target.toLocaleString()} target` : ""}
              {dirty ? " · unsaved changes" : saveState === "saving" ? " · saving…" : ""}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={() => void handleSave()} disabled={!dirty || saveState === "saving"}>
              {saveState === "saving" ? "Saving…" : "Save chapter"}
            </Button>
            <span className="text-xs text-muted-foreground">
              Saves only this chapter via the chapters API; other slots stay untouched.
            </span>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="destructive" className="ml-auto">
                  Delete
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this chapter?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently removes chapter {chapter.chapter_number}
                    {title ? ` (“${title}”)` : ""} and its manuscript text from your novel. This
                    cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void handleDelete()}>
                    Delete chapter
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      </section>
    </div>
  );
}

  const addChapterSchema = z.object({
  title: z.string().min(1, "A chapter title is required."),
  word_count_target: z.string(),
});
type AddChapterValues = z.infer<typeof addChapterSchema>;

/**
 * Manual chapter slot creation (DESIGN_SPEC §3.16 "Add chapter slot",
 * REQ-043): appends an ordered slot; the new chapter opens in the center.
 */
export function AddChapterDialog({
  novelId,
  open,
  onOpenChange,
  onCreated,
}: {
  novelId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: ChapterOut) => void;
}) {
  const form = useForm<AddChapterValues>({
    resolver: zodResolver(addChapterSchema),
    defaultValues: { title: "", word_count_target: "" },
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  async function submit(values: AddChapterValues) {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      const target = Number.parseInt(values.word_count_target, 10);
      const created = await createChapter(
        novelId,
        {
          title: values.title.trim(),
          word_count_target: Number.isFinite(target) && target > 0 ? target : null,
        },
        token
      );
      form.reset({ title: "", word_count_target: "" });
      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add the chapter slot.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add chapter slot</DialogTitle>
          <DialogDescription>
            Adds a chapter to your manuscript grid. It appears in the Chapters list and persists
            after reload.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id="add-chapter-form"
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => void submit(values))}
          >
            <FormField
              control={form.control}
              name="title"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Title</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder="e.g. The Ferry Crossing" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="word_count_target"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Word target</FormLabel>
                  <FormControl>
                    <Input inputMode="numeric" placeholder="optional" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {errorMessage && (
              <p role="alert" className="text-sm text-red-700">
                {errorMessage}
              </p>
            )}
          </form>
        </Form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="add-chapter-form" disabled={submitting}>
            {submitting ? "Adding…" : "Add chapter"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
