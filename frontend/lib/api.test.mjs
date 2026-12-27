// Unit tests for the export download helper in lib/api.ts (Node built-in test
// runner + TS type stripping; no new dependencies). Plain .mjs so the Next
// `tsc --noEmit` project graph is untouched while `node --test` discovers it.
import test from "node:test";
import assert from "node:assert/strict";
import { downloadNovelExport } from "./api.ts";

/** Swap in test globals for the DOM/fetch surface downloadNovelExport uses. */
function withStubs({ ok, status, statusText, json, disposition, body }, run) {
  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  const requested = [];
  const clicked = [];
  globalThis.fetch = async (url, init) => {
    requested.push({ url, init });
    return {
      ok,
      status,
      statusText,
      headers: {
        get: (name) =>
          name.toLowerCase() === "content-disposition" ? disposition : null,
      },
      json: async () => {
        if (json === undefined) throw new Error("not json");
        return json;
      },
      blob: async () => new Blob([body ?? "file bytes"]),
    };
  };
  globalThis.document = {
    body: { appendChild: (node) => clicked.push(node) },
    createElement: () => ({ click() {}, remove() {} }),
  };
  URL.createObjectURL = () => "blob:fake-url";
  URL.revokeObjectURL = () => {};

  return run({ requested, clicked }).finally(() => {
    globalThis.fetch = originalFetch;
    globalThis.document = originalDocument;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
}

const TOKEN = "test-access-token";

test("docx export hits the backend endpoint with a bearer token", async () => {
  await withStubs(
    { ok: true, disposition: 'attachment; filename="my-novel.docx"' },
    async ({ requested, clicked }) => {
      await downloadNovelExport(7, "docx", TOKEN);
      assert.match(requested[0].url, /\/api\/novels\/7\/export\?format=docx$/);
      assert.equal(requested[0].init.headers.Authorization, `Bearer ${TOKEN}`);
      assert.equal(clicked.length, 1, "download link appended + clicked");
      assert.equal(clicked[0].download, "my-novel.docx");
    }
  );
});

test("missing Content-Disposition falls back to per-format extensions", async () => {
  for (const [format, expected] of [
    ["markdown", "novel.md"],
    ["pdf", "novel.pdf"],
    ["docx", "novel.docx"],
  ]) {
    await withStubs({ ok: true, disposition: null }, async ({ clicked }) => {
      await downloadNovelExport(1, format, TOKEN);
      assert.equal(clicked[0].download, expected);
    });
  }
});

test("failed export surfaces the API detail message", async () => {
  await withStubs(
    {
      ok: false,
      status: 409,
      statusText: "Conflict",
      json: { detail: "Novel has no generated chapters." },
    },
    async () => {
      await assert.rejects(
        () => downloadNovelExport(3, "docx", TOKEN),
        /Novel has no generated chapters\./
      );
    }
  );
});

test("non-JSON error bodies fall back to the status line", async () => {
  await withStubs(
    { ok: false, status: 502, statusText: "Bad Gateway", json: undefined },
    async () => {
      await assert.rejects(
        () => downloadNovelExport(3, "pdf", TOKEN),
        /502 Bad Gateway/
      );
    }
  );
});
