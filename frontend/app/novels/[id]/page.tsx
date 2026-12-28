import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabaseServer";
import { getNovel, getStages, type Stage } from "@/lib/api";
import NovelStudioShell from "./NovelStudioShell";

/**
 * Story Studio route (DESIGN_SPEC §3.12, ARCHITECTURE §4.7.1).
 *
 * The server component owns the session redirect and the initial reads —
 * `getNovel` (fields + chapters + characters + creatures + canon records) and
 * `getStages` — then hands both to the client `NovelStudioShell`, which owns
 * the `?section=` selection and renders the left nav + center work panel.
 * Nothing here stacks navigation lists above content (UI-ADR-6): the center
 * shows exactly one selected section.
 */
export default async function NovelDetailPage({ params }: { params: { id: string } }) {
  const supabase = createServerSupabaseClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) {
    redirect("/login");
  }

  const novel = await getNovel(Number(params.id), session.access_token);

  let initialStages: Stage[] | null = null;
  try {
    const stages = await getStages(novel.id, session.access_token);
    initialStages = [...stages].sort((a, b) => a.position - b.position);
  } catch {
    // The shell falls back to a client-side fetch + named error state.
    initialStages = null;
  }

  return (
    <div className="flex min-h-[calc(100vh-0px)] flex-col">
      <NovelStudioShell novel={novel} initialStages={initialStages} />
    </div>
  );
}
