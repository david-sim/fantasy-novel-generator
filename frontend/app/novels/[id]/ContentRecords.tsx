"use client";

/**
 * Content sections — Characters / Creatures / World & Cast (Canon)
 * (DESIGN_SPEC §3.16, ARCHITECTURE §4.7.5, UI-ADR-10, REQ-042/REQ-043).
 *
 * Every record opened from the left-nav renders in the center panel with an
 * editable form; edits/deletes go through the owner-scoped CRUD endpoints.
 * Manual records save with `provenance="writer"` server-side. Empty sections
 * show named empty-state copy with an inline Add action. Story/record content
 * is untrusted data at render — plain React text nodes only, never HTML.
 */
import * as React from "react";
import { createClient } from "@/lib/supabaseClient";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";

import {
  createCanonRecord,
  createCharacter,
  createCreature,
  deleteCanonRecord,
  deleteCharacter,
  deleteCreature,
  humanizeIdentifier,
  updateCanonRecord,
  updateCharacter,
  updateCreature,
  type CanonRecordOut,
  type CharacterOut,
  type CreatureOut,
  type RecordStatus,
} from "@/lib/api";
import { CANON_RECORD_TYPES } from "@/lib/sections";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

/* ---------------------------------------------------------------- badges */

const RECORD_STATUS_LABELS: Record<RecordStatus, string> = {
  provisional: "Provisional",
  approved: "Approved",
  discarded: "Discarded",
  superseded: "Superseded",
};

const RECORD_STATUS_VARIANTS: Record<
  RecordStatus,
  "default" | "secondary" | "outline" | "destructive"
> = {
  provisional: "secondary",
  approved: "default",
  discarded: "outline",
  superseded: "outline",
};

/** Status + provenance chip — always a text label, never color alone (NFR-009). */
export function RecordStatusBadge({
  status,
  provenance,
}: {
  status?: RecordStatus | null;
  provenance?: string | null;
}) {
  if (!status && !provenance) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {status && (
        <Badge variant={RECORD_STATUS_VARIANTS[status] ?? "secondary"}>
          {RECORD_STATUS_LABELS[status] ?? status}
        </Badge>
      )}
      {provenance && (
        <Badge variant="outline">from {provenance === "agent" ? "agent" : "you"}</Badge>
      )}
    </span>
  );
}

/* ------------------------------------------------------ shared bits */

type SaveState = "idle" | "saving" | "saved" | "error";

function RecordViewHeader({
  title,
  headingRef,
  children,
}: {
  title: string;
  headingRef: React.RefObject<HTMLHeadingElement>;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border bg-card p-4 text-card-foreground">
      <h2
        id={`record-heading-${title}`}
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold leading-tight focus:outline-none"
      >
        {title}
      </h2>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {children}
      </div>
    </section>
  );
}

function SaveStatusLine({
  saveState,
  errorMessage,
  noun,
}: {
  saveState: SaveState;
  errorMessage: string | null;
  noun: string;
}) {
  return (
    <div aria-live="polite" className="contents">
      {saveState === "saved" && (
        <p className="text-sm text-green-700">Saved — this {noun} persists after reload.</p>
      )}
      {saveState === "error" && (
        <p role="alert" className="text-sm text-red-700">
          {errorMessage ?? `Failed to save the ${noun}. Nothing was changed.`}
        </p>
      )}
    </div>
  );
}

function DeleteConfirm({ onDelete }: { onDelete: () => Promise<void> }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive" className="ml-auto">
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this record?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently removes it from your novel. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => void onDelete()}>Delete record</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/* ------------------------------------------------------------ characters */

const characterSchema = z.object({
  name: z.string().min(1, "A name is required."),
  role: z.string(),
  personality: z.string(),
  backstory: z.string(),
  abilities: z.string(),
  arc_summary: z.string(),
});
type CharacterFormValues = z.infer<typeof characterSchema>;

export function CharacterRecordView({
  novelId,
  character,
  onChanged,
  onDeleted,
}: {
  novelId: number;
  character: CharacterOut;
  onChanged: () => void | Promise<void>;
  onDeleted: () => void;
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const form = useForm<CharacterFormValues>({
    resolver: zodResolver(characterSchema),
    defaultValues: {
      name: character.name ?? "",
      role: character.role ?? "",
      personality: character.personality ?? "",
      backstory: character.backstory ?? "",
      abilities: character.abilities ?? "",
      arc_summary: character.arc_summary ?? "",
    },
  });

  React.useEffect(() => {
    form.reset({
      name: character.name ?? "",
      role: character.role ?? "",
      personality: character.personality ?? "",
      backstory: character.backstory ?? "",
      abilities: character.abilities ?? "",
      arc_summary: character.arc_summary ?? "",
    });
    setSaveState("idle");
    setErrorMessage(null);
    headingRef.current?.focus();
  }, [character, form]);

  async function handleSave(values: CharacterFormValues) {
    setSaveState("saving");
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await updateCharacter(novelId, character.id, values, token);
      setSaveState("saved");
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to save the character.");
    }
  }

  async function handleDelete() {
    try {
      const token = await getAccessToken();
      await deleteCharacter(novelId, character.id, token);
      onDeleted();
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete the character.");
    }
  }

  return (
    <div className="space-y-3">
      <RecordViewHeader title={character.name || "Character"} headingRef={headingRef}>
        <RecordStatusBadge status={character.status} provenance={character.provenance} />
      </RecordViewHeader>
      <Form {...form}>
        <form
          className="space-y-4 rounded-lg border bg-card p-4"
          onSubmit={form.handleSubmit((values) => void handleSave(values))}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="role"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Role</FormLabel>
                <FormControl>
                  <Input placeholder="e.g. reluctant heir" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="personality"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Personality</FormLabel>
                <FormControl>
                  <Textarea rows={3} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="backstory"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Backstory</FormLabel>
                <FormControl>
                  <Textarea rows={4} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="abilities"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Abilities</FormLabel>
                <FormControl>
                  <Textarea rows={3} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="arc_summary"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Arc summary</FormLabel>
                <FormControl>
                  <Textarea rows={3} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SaveStatusLine saveState={saveState} errorMessage={errorMessage} noun="character" />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saveState === "saving"}>
              {saveState === "saving" ? "Saving…" : "Save changes"}
            </Button>
            <DeleteConfirm onDelete={handleDelete} />
          </div>
        </form>
      </Form>
    </div>
  );
}

/* ------------------------------------------------------------- creatures */

const creatureSchema = z.object({
  name: z.string().min(1, "A name is required."),
  species_type: z.string(),
  ecology: z.string(),
  magical_traits: z.string(),
  lore_description: z.string(),
});
type CreatureFormValues = z.infer<typeof creatureSchema>;

export function CreatureRecordView({
  novelId,
  creature,
  onChanged,
  onDeleted,
}: {
  novelId: number;
  creature: CreatureOut;
  onChanged: () => void | Promise<void>;
  onDeleted: () => void;
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const form = useForm<CreatureFormValues>({
    resolver: zodResolver(creatureSchema),
    defaultValues: {
      name: creature.name ?? "",
      species_type: creature.species_type ?? "",
      ecology: creature.ecology ?? "",
      magical_traits: creature.magical_traits ?? "",
      lore_description: creature.lore_description ?? "",
    },
  });

  React.useEffect(() => {
    form.reset({
      name: creature.name ?? "",
      species_type: creature.species_type ?? "",
      ecology: creature.ecology ?? "",
      magical_traits: creature.magical_traits ?? "",
      lore_description: creature.lore_description ?? "",
    });
    setSaveState("idle");
    setErrorMessage(null);
    headingRef.current?.focus();
  }, [creature, form]);

  async function handleSave(values: CreatureFormValues) {
    setSaveState("saving");
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await updateCreature(novelId, creature.id, values, token);
      setSaveState("saved");
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to save the creature.");
    }
  }

  async function handleDelete() {
    try {
      const token = await getAccessToken();
      await deleteCreature(novelId, creature.id, token);
      onDeleted();
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete the creature.");
    }
  }

  return (
    <div className="space-y-3">
      <RecordViewHeader title={creature.name || "Creature"} headingRef={headingRef}>
        <RecordStatusBadge status={creature.status} provenance={creature.provenance} />
      </RecordViewHeader>
      <Form {...form}>
        <form
          className="space-y-4 rounded-lg border bg-card p-4"
          onSubmit={form.handleSubmit((values) => void handleSave(values))}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="species_type"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Species</FormLabel>
                <FormControl>
                  <Input placeholder="e.g. bog wyrm" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="ecology"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Ecology</FormLabel>
                <FormControl>
                  <Textarea rows={3} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="magical_traits"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Magical traits</FormLabel>
                <FormControl>
                  <Textarea rows={3} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="lore_description"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Lore description</FormLabel>
                <FormControl>
                  <Textarea rows={5} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SaveStatusLine saveState={saveState} errorMessage={errorMessage} noun="creature" />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saveState === "saving"}>
              {saveState === "saving" ? "Saving…" : "Save changes"}
            </Button>
            <DeleteConfirm onDelete={handleDelete} />
          </div>
        </form>
      </Form>
    </div>
  );
}

/* ----------------------------------------------------------- canon records */

const canonEditSchema = z.object({
  name: z.string().min(1, "A name is required."),
  content: z.string(),
});
type CanonFormValues = z.infer<typeof canonEditSchema>;

export function CanonRecordView({
  novelId,
  record,
  onChanged,
  onDeleted,
}: {
  novelId: number;
  record: CanonRecordOut;
  onChanged: () => void | Promise<void>;
  onDeleted: () => void;
}) {
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const form = useForm<CanonFormValues>({
    resolver: zodResolver(canonEditSchema),
    defaultValues: { name: record.name ?? "", content: record.content ?? "" },
  });

  React.useEffect(() => {
    form.reset({ name: record.name ?? "", content: record.content ?? "" });
    setSaveState("idle");
    setErrorMessage(null);
    headingRef.current?.focus();
  }, [record, form]);

  async function handleSave(values: CanonFormValues) {
    setSaveState("saving");
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await updateCanonRecord(novelId, record.id, values, token);
      setSaveState("saved");
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to save the canon record.");
    }
  }

  async function handleDelete() {
    try {
      const token = await getAccessToken();
      await deleteCanonRecord(novelId, record.id, token);
      onDeleted();
      await onChanged();
    } catch (err) {
      setSaveState("error");
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete the record.");
    }
  }

  return (
    <div className="space-y-3">
      <RecordViewHeader title={record.name || "Canon record"} headingRef={headingRef}>
        <Badge variant="outline">{humanizeIdentifier(record.record_type)}</Badge>
        <RecordStatusBadge status={record.status} provenance={record.provenance} />
      </RecordViewHeader>
      <Form {...form}>
        <form
          className="space-y-4 rounded-lg border bg-card p-4"
          onSubmit={form.handleSubmit((values) => void handleSave(values))}
        >
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Name</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="content"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Content</FormLabel>
                <FormControl>
                  <Textarea rows={6} className="whitespace-pre-wrap" {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <SaveStatusLine saveState={saveState} errorMessage={errorMessage} noun="record" />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saveState === "saving"}>
              {saveState === "saving" ? "Saving…" : "Save changes"}
            </Button>
            <DeleteConfirm onDelete={handleDelete} />
          </div>
        </form>
      </Form>
    </div>
  );
}

/* ---------------------------------------------------------- add dialogs */

const addCharacterSchema = z.object({
  name: z.string().min(1, "A name is required."),
  role: z.string(),
});
type AddCharacterValues = z.infer<typeof addCharacterSchema>;

export function AddCharacterDialog({
  novelId,
  open,
  onOpenChange,
  onCreated,
}: {
  novelId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const form = useForm<AddCharacterValues>({
    resolver: zodResolver(addCharacterSchema),
    defaultValues: { name: "", role: "" },
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  async function submit(values: AddCharacterValues) {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await createCharacter(novelId, values, token);
      form.reset({ name: "", role: "" });
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add the character.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add character</DialogTitle>
          <DialogDescription>
            Manual characters are saved with your authorship and appear in the Characters list —
            they persist after reload.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id="add-character-form"
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => void submit(values))}
          >
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Role</FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. mentor, antagonist" {...field} />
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
          <Button type="submit" form="add-character-form" disabled={submitting}>
            {submitting ? "Adding…" : "Add character"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const addCreatureSchema = z.object({
  name: z.string().min(1, "A name is required."),
  species_type: z.string(),
});
type AddCreatureValues = z.infer<typeof addCreatureSchema>;

export function AddCreatureDialog({
  novelId,
  open,
  onOpenChange,
  onCreated,
}: {
  novelId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const form = useForm<AddCreatureValues>({
    resolver: zodResolver(addCreatureSchema),
    defaultValues: { name: "", species_type: "" },
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  async function submit(values: AddCreatureValues) {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await createCreature(novelId, values, token);
      form.reset({ name: "", species_type: "" });
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add the creature.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add creature</DialogTitle>
          <DialogDescription>
            Manual creatures are saved with your authorship and appear in the Creatures list —
            they persist after reload.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id="add-creature-form"
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => void submit(values))}
          >
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="species_type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Species</FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. bog wyrm" {...field} />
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
          <Button type="submit" form="add-creature-form" disabled={submitting}>
            {submitting ? "Adding…" : "Add creature"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const addCanonSchema = z.object({
  name: z.string().min(1, "A name is required."),
  record_type: z.string().min(1, "Choose a record type."),
  content: z.string(),
});
type AddCanonValues = z.infer<typeof addCanonSchema>;

export function AddCanonDialog({
  novelId,
  open,
  onOpenChange,
  onCreated,
}: {
  novelId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const form = useForm<AddCanonValues>({
    resolver: zodResolver(addCanonSchema),
    defaultValues: { name: "", record_type: "place", content: "" },
  });
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  async function submit(values: AddCanonValues) {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const token = await getAccessToken();
      await createCanonRecord(novelId, values, token);
      form.reset({ name: "", record_type: "place", content: "" });
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to add the canon record.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add canon record</DialogTitle>
          <DialogDescription>
            Places, factions, magic rules and other world/cast entries. Manual records appear in
            the World &amp; Cast list with your authorship.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id="add-canon-form"
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => void submit(values))}
          >
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="record_type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Type</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose a record type" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {CANON_RECORD_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>
                          {humanizeIdentifier(type)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="content"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Content</FormLabel>
                  <FormControl>
                    <Textarea rows={4} {...field} />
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
          <Button type="submit" form="add-canon-form" disabled={submitting}>
            {submitting ? "Adding…" : "Add record"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------- empty states */

/**
 * Section empty state (DESIGN_SPEC §3.16, REQ-043): names the section and the
 * action that fills it, with an inline Add button — never displacing the
 * center panel.
 */
export function SectionEmptyState({
  label,
  emptyCopy,
  addLabel,
  onAdd,
}: {
  label: string;
  emptyCopy: string;
  addLabel: string;
  onAdd: () => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
      <p>
        <span className="font-medium text-foreground">{label}:</span> {emptyCopy}
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onAdd}>
        {addLabel}
      </Button>
    </div>
  );
}
