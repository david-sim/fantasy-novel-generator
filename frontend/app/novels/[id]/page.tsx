import Link from "next/link";
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabaseServer";
import { getNovel } from "@/lib/api";
import DraftingPanel from "./DraftingPanel";
import ReviewPanel from "./ReviewPanel";
import ExportButtons from "./ExportButtons";
import StageRail from "./StageRail";

export default async function NovelDetailPage({ params }: { params: { id: string } }) {
  const supabase = createServerSupabaseClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) {
    redirect("/login");
  }

  const novel = await getNovel(Number(params.id), session.access_token);
  const hasContent = novel.chapters.some((chapter) => !!chapter.content?.trim());

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 sm:space-y-8 sm:p-8">
      <div>
        <Link
          href="/novels"
          className="mb-3 inline-block text-sm text-gray-500 hover:text-gray-800"
        >
          &larr; Back to My Novels
        </Link>
        <h1 className="text-xl font-semibold sm:text-2xl">{novel.title}</h1>
        <div className="mt-1 flex flex-wrap gap-2 text-sm text-gray-500">
          {novel.genre && (
            <span className="rounded-full bg-gray-100 px-2 py-0.5">{novel.genre}</span>
          )}
          {novel.tone && (
            <span className="rounded-full bg-gray-100 px-2 py-0.5">{novel.tone}</span>
          )}
          <span className="rounded-full bg-gray-100 px-2 py-0.5">
            {novel.chapters.length} chapter{novel.chapters.length === 1 ? "" : "s"}
          </span>
        </div>
        {novel.synopsis && <p className="mt-3 text-gray-600">{novel.synopsis}</p>}
      </div>

      <StageRail novelId={novel.id} />

      <DraftingPanel novelId={novel.id} />

      <ReviewPanel novelId={novel.id} />

      <section className="rounded border border-gray-200 p-4">
        <h2 className="mb-2 text-lg font-semibold">Export</h2>
        <ExportButtons novelId={novel.id} hasContent={hasContent} />
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Chapters</h2>
        {novel.chapters.length === 0 ? (
          <p className="text-sm text-gray-500">No chapters generated yet.</p>
        ) : (
          <ul className="space-y-2">
            {novel.chapters.map((chapter) => (
              <li key={chapter.id} className="rounded border border-gray-200 p-3">
                <p className="font-medium">
                  Chapter {chapter.chapter_number}
                  {chapter.title ? `: ${chapter.title}` : ""}
                </p>
                {chapter.summary && (
                  <p className="mt-1 text-sm text-gray-600">{chapter.summary}</p>
                )}
                {chapter.content && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-sm font-medium text-blue-600 hover:underline">
                      Read chapter
                    </summary>
                    <div className="mt-3 whitespace-pre-wrap border-t border-gray-100 pt-3 text-sm leading-relaxed text-gray-800">
                      {chapter.content}
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Characters</h2>
        {novel.characters.length === 0 ? (
          <p className="text-sm text-gray-500">No characters generated yet.</p>
        ) : (
          <ul className="space-y-2">
            {novel.characters.map((character) => (
              <li key={character.id} className="rounded border border-gray-200 p-3">
                <p className="font-medium">
                  {character.name}
                  {character.role ? ` — ${character.role}` : ""}
                </p>
                {character.backstory && (
                  <p className="mt-1 whitespace-pre-wrap text-sm text-gray-600">
                    {character.backstory}
                  </p>
                )}
                {character.arc_summary && (
                  <p className="mt-1 whitespace-pre-wrap text-sm text-gray-500">
                    <span className="font-medium text-gray-700">Arc:</span> {character.arc_summary}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Creatures</h2>
        {novel.creatures.length === 0 ? (
          <p className="text-sm text-gray-500">No creatures generated yet.</p>
        ) : (
          <ul className="space-y-2">
            {novel.creatures.map((creature) => (
              <li key={creature.id} className="rounded border border-gray-200 p-3">
                <p className="font-medium">
                  {creature.name}
                  {creature.species_type ? ` — ${creature.species_type}` : ""}
                </p>
                {creature.lore_description && (
                  <p className="mt-1 whitespace-pre-wrap text-sm text-gray-600">
                    {creature.lore_description}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

