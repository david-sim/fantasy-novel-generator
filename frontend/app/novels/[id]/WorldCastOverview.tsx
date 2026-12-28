"use client";

/**
 * World & Cast overview (DESIGN_SPEC §3.18, UI-ADR-14, ADR-022, REQ-049).
 *
 * Selecting the `world_and_cast` stage renders this overview in the center
 * panel IN ADDITION to the `world_and_cast_builder` agent panel — the
 * Propose/Ask controls stay reachable below it (the shell composes both).
 *
 * - Three blocks: **Characters** (name + role), **Creatures** (name +
 *   species) and **World & Cast** (canon records grouped by `record_type`).
 * - Each row shows name / type / status (text badge, never color alone,
 *   NFR-009) plus a truncated first-line content preview, and links to its
 *   detail view (`?section=character:{id}` etc, REQ-037/042).
 * - Data comes from the already-fetched `GET /novels/{id}` detail through
 *   the pure `buildWorldCastOverview` model — no per-record fetch, and
 *   rendering or selecting a row NEVER starts an agent run (REQ-031/049).
 * - Empty blocks show the REQ-043 empty-state copy with inline Add
 *   affordances.
 *
 * Record content is untrusted data at render: React text nodes only.
 */
import * as React from "react";
import { humanizeIdentifier, type NovelDetail } from "@/lib/api";
import {
  buildWorldCastOverview,
  sectionKey,
  type Section,
  type WorldCastOverviewRow,
} from "@/lib/sections";
import { RecordStatusBadge, SectionEmptyState } from "./ContentRecords";

const URL_BASE = (novelId: number) => `/novels/${novelId}`;

function OverviewRow({
  novelId,
  row,
  onSelect,
}: {
  novelId: number;
  row: WorldCastOverviewRow;
  onSelect: (section: Section) => void;
}) {
  const section: Section = { kind: row.kind, id: String(row.id) };
  return (
    <li className="rounded border border-gray-200 bg-white px-3 py-2">
      <a
        href={`${URL_BASE(novelId)}?section=${encodeURIComponent(sectionKey(section))}`}
        data-section-link
        onClick={(event) => {
          // Shell-routable shallow navigation (ADR-017); the href keeps the
          // row a real link for middle-click / new-tab and screen readers.
          event.preventDefault();
          onSelect(section);
        }}
        className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
          <span className="font-semibold text-gray-900">{row.name}</span>
          {row.type && (
            <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium">
              {humanizeIdentifier(row.type)}
            </span>
          )}
          <RecordStatusBadge status={row.status} />
        </span>
        {row.preview && (
          <span className="mt-1 block truncate text-sm text-gray-700">{row.preview}</span>
        )}
      </a>
    </li>
  );
}

function OverviewBlock({
  heading,
  emptyCopy,
  addLabel,
  rows,
  novelId,
  onSelect,
  onAdd,
}: {
  heading: string;
  emptyCopy: string;
  addLabel: string;
  rows: WorldCastOverviewRow[];
  novelId: number;
  onSelect: (section: Section) => void;
  onAdd: () => void;
}) {
  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold text-gray-800">
        {heading}{" "}
        <span className="font-normal text-gray-500">({rows.length})</span>
      </h4>
      {rows.length === 0 ? (
        <div className="mt-2">
          <SectionEmptyState
            label={heading}
            emptyCopy={emptyCopy}
            addLabel={addLabel}
            onAdd={onAdd}
          />
        </div>
      ) : (
        <ul className="mt-2 space-y-2">
          {rows.map((row) => (
            <OverviewRow key={`${row.kind}-${row.id}`} novelId={novelId} row={row} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </div>
  );
}

export default function WorldCastOverview({
  novelId,
  detail,
  onSelect,
  onAdd,
}: {
  novelId: number;
  /** The novel detail the shell already fetched (records + typed rows). */
  detail: Pick<NovelDetail, "characters" | "creatures" | "canon_records">;
  /** Shallow-select a record's detail view in the center panel. */
  onSelect: (section: Section) => void;
  /** Open the shell's manual Add dialog for a block (REQ-043). */
  onAdd: (target: "character" | "creature" | "canon") => void;
}) {
  const model = React.useMemo(() => buildWorldCastOverview(detail), [detail]);

  return (
    <section
      aria-labelledby="world-cast-overview-heading"
      className="rounded border border-gray-200 bg-gray-50/70 p-4"
    >
      <h3 id="world-cast-overview-heading" className="text-base font-semibold">
        World &amp; Cast overview
      </h3>
      <p className="mt-1 text-xs text-gray-600">
        Your current world and cast records at a glance — {model.total} record
        {model.total === 1 ? "" : "s"} so far. Select any row to open it in the
        editor below the panel; nothing here starts an agent run. The{" "}
        <span className="font-medium">World and Cast builder</span> controls
        stay right beneath this overview.
      </p>

      <OverviewBlock
        heading="Characters"
        emptyCopy="No characters yet — run World and Cast, or add one manually."
        addLabel="Add character"
        rows={model.characters}
        novelId={novelId}
        onSelect={onSelect}
        onAdd={() => onAdd("character")}
      />
      <OverviewBlock
        heading="Creatures"
        emptyCopy="No creatures yet — run World and Cast, or add one manually."
        addLabel="Add creature"
        rows={model.creatures}
        novelId={novelId}
        onSelect={onSelect}
        onAdd={() => onAdd("creature")}
      />

      <div className="mt-4">
        <h4 className="text-sm font-semibold text-gray-800">
          World &amp; Cast records{" "}
          <span className="font-normal text-gray-500">
            ({model.canonGroups.reduce((sum, group) => sum + group.rows.length, 0)})
          </span>
        </h4>
        {model.canonGroups.length === 0 ? (
          <div className="mt-2">
            <SectionEmptyState
              label="World & Cast"
              emptyCopy="No canon records yet — run World and Cast, or add one manually."
              addLabel="Add canon record"
              onAdd={() => onAdd("canon")}
            />
          </div>
        ) : (
          model.canonGroups.map((group) => (
            <div key={group.recordType} className="mt-3">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                {humanizeIdentifier(group.recordType)} ({group.rows.length})
              </p>
              <ul className="mt-2 space-y-2">
                {group.rows.map((row) => (
                  <OverviewRow key={`canon-${row.id}`} novelId={novelId} row={row} onSelect={onSelect} />
                ))}
              </ul>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
