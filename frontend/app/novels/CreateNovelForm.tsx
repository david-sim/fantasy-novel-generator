"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabaseClient";
import { createNovel } from "@/lib/api";

interface CreateNovelFormProps {
  defaultOpen?: boolean;
}

export default function CreateNovelForm({ defaultOpen = false }: CreateNovelFormProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [title, setTitle] = useState("");
  const [genre, setGenre] = useState("");
  const [tone, setTone] = useState("");
  const [themes, setThemes] = useState("");
  const [synopsis, setSynopsis] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Please enter a title for your novel.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session) {
        router.push("/login");
        return;
      }

      const novel = await createNovel(
        {
          title: trimmedTitle,
          genre: genre.trim() || undefined,
          tone: tone.trim() || undefined,
          themes: themes.trim() || undefined,
          synopsis: synopsis.trim() || undefined,
        },
        session.access_token
      );

      router.push(`/novels/${novel.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create novel.");
      setSubmitting(false);
    }
  }

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="rounded bg-black px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-800"
      >
        + New Novel
      </button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-6 rounded border border-gray-200 bg-gray-50 p-4 sm:p-6"
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-base font-semibold">Create a New Novel</h2>
        <button
          type="button"
          onClick={() => {
            setIsOpen(false);
            setError(null);
          }}
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          Cancel
        </button>
      </div>

      {error && (
        <p className="mb-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="space-y-3">
        <div>
          <label htmlFor="novel-title" className="block text-sm font-medium text-gray-700">
            Title <span className="text-red-500">*</span>
          </label>
          <input
            id="novel-title"
            type="text"
            required
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. The Shattered Crown"
            className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-black focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="novel-genre" className="block text-sm font-medium text-gray-700">
              Genre
            </label>
            <input
              id="novel-genre"
              type="text"
              maxLength={100}
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              placeholder="e.g. High Fantasy"
              className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-black focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="novel-tone" className="block text-sm font-medium text-gray-700">
              Tone
            </label>
            <input
              id="novel-tone"
              type="text"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              placeholder="e.g. Epic, Dark"
              className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-black focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="novel-themes" className="block text-sm font-medium text-gray-700">
            Themes
          </label>
          <input
            id="novel-themes"
            type="text"
            value={themes}
            onChange={(e) => setThemes(e.target.value)}
            placeholder="e.g. Betrayal, Redemption, Ancient Magic"
            className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-black focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="novel-synopsis" className="block text-sm font-medium text-gray-700">
            Synopsis
          </label>
          <textarea
            id="novel-synopsis"
            rows={3}
            value={synopsis}
            onChange={(e) => setSynopsis(e.target.value)}
            placeholder="Brief premise or world overview..."
            className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-black focus:outline-none"
          />
        </div>
      </div>

      <div className="mt-4 flex justify-end gap-2">
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-800 disabled:opacity-50"
        >
          {submitting ? "Creating..." : "Create Novel"}
        </button>
      </div>
    </form>
  );
}
