import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  DOMAINS,
  KNOWLEDGE_API_PATH,
  KnowledgeError,
  LIMITS,
  assertDocumentId,
  assertKnowledgeKey,
  buildKnowledgeUrl,
  createKnowledgeClient,
  errorEnvelope,
  isUuidV7,
  isValidKnowledgeKey,
  normalizeKnowledgeBaseUrl,
  okEnvelope,
  parseKnowledgeEnvelope,
  redactSecret,
  uuidv7,
  validateDeletionRequest,
  validateDocumentContent,
  validateDocumentPatch,
  validateListQuery,
  validateSearch,
} from "../../apps/knowledge/core.ts";

const KEY = "knw_0123456789abcdef_" + "A".repeat(43);
const DOC_ID = "0195c9b0-9f00-7000-8000-000000000001";

assert.equal(isValidKnowledgeKey(KEY), true);

function mockFetch(responder) {
  const calls = [];
  const ctx = {
    signal: new AbortController().signal,
    fetch: async (input, init) => {
      const call = {
        url: String(input),
        method: String(init?.method ?? "GET"),
        headers: init?.headers ?? {},
        body: typeof init?.body === "string" ? init.body : undefined,
        redirect: init?.redirect,
      };
      calls.push(call);
      const result = responder(call);
      return new Response(result.body, { status: result.status ?? 200 });
    },
  };
  return { ctx, calls };
}

const TARGET = { baseUrl: "https://knowledge.example.com", apiKey: KEY };

test("accepts only dedicated knw_ keys and never echoes a bad one", () => {
  assert.equal(assertKnowledgeKey(KEY), KEY);
  for (const bad of [
    "",
    "piroam_abc",
    "knw_short_" + "A".repeat(43),
    "knw_0123456789ABCDEF_" + "A".repeat(43),
    "knw_0123456789abcdef_" + "A".repeat(42),
    "knw_0123456789abcdef_" + "A".repeat(43) + "!",
  ]) {
    assert.throws(
      () => assertKnowledgeKey(bad),
      (err) => err instanceof KnowledgeError && err.code === "invalid_api_key" && !err.message.includes(bad || "@@"),
    );
  }
  assert.equal(redactSecret(`Bearer ${KEY} failed with ${KEY}`).includes(KEY), false);
});

test("normalizes HTTPS origins onto the fixed /x/knowledge/v1 base", () => {
  assert.equal(normalizeKnowledgeBaseUrl("https://knowledge.example.com"), `https://knowledge.example.com${KNOWLEDGE_API_PATH}`);
  assert.equal(
    normalizeKnowledgeBaseUrl("https://knowledge.example.com/x/knowledge/v1/"),
    `https://knowledge.example.com${KNOWLEDGE_API_PATH}`,
  );
  assert.equal(normalizeKnowledgeBaseUrl(undefined), `https://knowledge.example.com${KNOWLEDGE_API_PATH}`);
});

test("refuses path overrides, query, fragments, userinfo, ports and non-HTTPS", () => {
  for (const bad of [
    "http://knowledge.example.com",
    "ftp://knowledge.example.com",
    "https://knowledge.example.com/other",
    "https://knowledge.example.com/x/roam-api/v1",
    "https://knowledge.example.com//evil.example",
    "https://knowledge.example.com/x/knowledge/v1/extra",
    "https://knowledge.example.com?x=1",
    "https://knowledge.example.com#frag",
    "https://user:pass@example.com",
    "https://user@example.com",
    "https://knowledge.example.com:8443",
    "https://knowledge.example.com/x/knowledge/v1?foo=bar",
    "not a url",
    "https://knowledge.example.com\\\\@evil.example",
  ]) {
    assert.throws(
      () => normalizeKnowledgeBaseUrl(bad),
      (err) => err instanceof KnowledgeError && err.code === "invalid_base_url",
      bad,
    );
  }
});

test("builds URLs under the fixed base and refuses path injection", () => {
  const base = "https://knowledge.example.com/x/knowledge/v1";
  assert.equal(buildKnowledgeUrl(base, "/documents"), `${base}/documents`);
  assert.equal(
    buildKnowledgeUrl(base, "/documents", { project: "wyrd werk", offset: 0, limit: 25 }),
    `${base}/documents?project=wyrd+werk&offset=0&limit=25`,
  );
  assert.equal(
    buildKnowledgeUrl("https://knowledge.example.com", `/documents/${DOC_ID}/history`),
    `${base}/documents/${DOC_ID}/history`,
  );
  for (const bad of [
    "documents",
    "//evil.example/documents",
    "/../documents",
    "/./documents",
    "/documents?x=1",
    "/documents#x",
    "/documents/@evil",
    "https://evil.example/x",
  ]) {
    assert.throws(
      () => buildKnowledgeUrl(base, bad),
      (err) => err instanceof KnowledgeError && err.code === "invalid_path",
      bad,
    );
  }
});

test("generates and validates UUIDv7 document ids", () => {
  const id = uuidv7(1_790_000_000_000);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(id.slice(0, 8), (1_790_000_000_000).toString(16).padStart(12, "0").slice(0, 8));
  assert.equal(isUuidV7(id), true);
  assert.equal(isUuidV7("0195c9b0-9f00-4000-8000-000000000001"), false);
  assert.equal(assertDocumentId(` ${DOC_ID} `), DOC_ID);
  for (const bad of ["", "abc", "../documents", `${DOC_ID}/history`, `${DOC_ID}?x=1`]) {
    assert.throws(() => assertDocumentId(bad), (err) => err instanceof KnowledgeError && err.code === "invalid_document_id");
  }
});

test("enforces field limits and the seven allowed domains", () => {
  assert.deepEqual([...DOMAINS], ["Projects", "Infrastructure", "Decisions", "Playbooks", "Research", "WyrdWerk"]);
  const doc = {
    domain: "Decisions",
    project: "p".repeat(LIMITS.project),
    title: "t".repeat(LIMITS.title),
    body: "b".repeat(LIMITS.body),
    source: "s".repeat(LIMITS.source),
  };
  assert.deepEqual(validateDocumentContent(doc), doc);
  assert.throws(() => validateDocumentContent({ ...doc, domain: "Other" }), (err) => err instanceof KnowledgeError && err.code === "invalid_domain");
  assert.throws(() => validateDocumentContent({ ...doc, title: "t".repeat(LIMITS.title + 1) }), /title_too_long/);
  assert.throws(() => validateDocumentContent({ ...doc, project: "p".repeat(LIMITS.project + 1) }), /project_too_long/);
  assert.throws(() => validateDocumentContent({ ...doc, source: "s".repeat(LIMITS.source + 1) }), /source_too_long/);
  assert.throws(() => validateDocumentContent({ ...doc, body: "b".repeat(LIMITS.body + 1) }), /body_too_long/);
  assert.throws(() => validateDocumentContent({ ...doc, title: "   " }), /invalid_title/);
  assert.deepEqual(validateDocumentPatch({ ...doc, version: 2 }), { ...doc, version: 2 });
  for (const version of [0, 1.5, -1, "1"]) {
    assert.throws(() => validateDocumentPatch({ ...doc, version }), /invalid_version/);
  }
  assert.deepEqual(validateDeletionRequest({ version: 3, reason: "superseded" }), { version: 3, reason: "superseded" });
  assert.throws(() => validateDeletionRequest({ version: 3, reason: "" }), /invalid_reason/);
  assert.throws(() => validateDeletionRequest({ version: 3 }), /invalid_reason/);
});

test("validates list and search inputs with documented defaults", () => {
  assert.deepEqual(validateListQuery({}), { offset: 0, limit: 25 });
  assert.deepEqual(validateListQuery({ project: "wyrdwerk", offset: 50, limit: 50 }), {
    project: "wyrdwerk",
    offset: 50,
    limit: 50,
  });
  for (const bad of [{ offset: -1 }, { offset: 1.2 }, { limit: 0 }, { limit: 101 }, { limit: 2.5 }, { project: "" }]) {
    assert.throws(() => validateListQuery(bad), (err) => err instanceof KnowledgeError);
  }
  assert.deepEqual(validateSearch({ query: "deploy" }), { query: "deploy" });
  assert.deepEqual(validateSearch({ query: "deploy", project: "p", semantic: true }), {
    query: "deploy",
    project: "p",
    semantic: true,
  });
  assert.throws(() => validateSearch({ query: "" }), /invalid_query/);
  assert.throws(() => validateSearch({ query: "x", semantic: "yes" }), /invalid_semantic/);
});

test("builds envelopes", () => {
  assert.deepEqual(okEnvelope({ items: [] }), { ok: true, data: { items: [] } });
  assert.deepEqual(errorEnvelope("not_found"), { ok: false, error: { code: "not_found" } });
  assert.deepEqual(errorEnvelope("bad code with spaces!"), { ok: false, error: { code: "upstream_error" } });
});

test("unwraps { ok: true, data } and maps { ok: false, error } to coded errors", () => {
  assert.deepEqual(parseKnowledgeEnvelope('{"ok":true,"data":{"items":[1]}}', 200), { items: [1] });
  assert.throws(
    () => parseKnowledgeEnvelope('{"ok":false,"error":{"code":"version_conflict"}}', 409),
    (err) => err instanceof KnowledgeError && err.code === "version_conflict" && err.status === 409,
  );
  assert.throws(
    () => parseKnowledgeEnvelope("not json", 502),
    (err) => err instanceof KnowledgeError && err.code === "unavailable",
  );
  assert.throws(
    () => parseKnowledgeEnvelope('{"ok":false,"error":{"code":"<script>"}}', 400),
    (err) => err instanceof KnowledgeError && err.code === "upstream_error",
  );
  assert.throws(
    () => parseKnowledgeEnvelope('{"ok":true,"data":{}}', 500),
    (err) => err instanceof KnowledgeError && err.code === "unavailable",
  );
});

test("client hits every documented route with Bearer auth and no redirects", async () => {
  const { ctx, calls } = mockFetch((call) => {
    if (call.url.endsWith("/search")) return { body: '{"ok":true,"data":{"results":[]}}' };
    if (call.url.endsWith("/capabilities")) return { body: '{"ok":true,"data":{"version":"v1","collection":"shared"}}' };
    if (call.url.endsWith("/collections")) return { body: '{"ok":true,"data":[{"id":"shared"}]}' };
    return { body: '{"ok":true,"data":{"id":"doc"}}' };
  });
  const client = createKnowledgeClient(ctx, TARGET);
  const content = { domain: "Decisions", project: "wyrdwerk", title: "T", body: "B", source: "https://notion.so/x" };

  await client.capabilities();
  await client.collections();
  await client.listDocuments({ project: "wyrdwerk" });
  await client.getDocument(DOC_ID);
  await client.documentHistory(DOC_ID);
  await client.search({ query: "deploy", project: "wyrdwerk", semantic: true });
  await client.createDocument(content);
  await client.updateDocument(DOC_ID, { ...content, version: 2 });
  await client.requestDeletion(DOC_ID, { version: 3, reason: "superseded" });

  const base = `https://knowledge.example.com${KNOWLEDGE_API_PATH}`;
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url.replace(base, "")}`),
    [
      "GET /capabilities",
      "GET /collections",
      "GET /documents?project=wyrdwerk&offset=0&limit=25",
      `GET /documents/${DOC_ID}`,
      `GET /documents/${DOC_ID}/history`,
      "POST /search",
      "POST /documents",
      `PATCH /documents/${DOC_ID}`,
      `POST /documents/${DOC_ID}/deletion-requests`,
    ],
  );
  for (const call of calls) {
    assert.equal(call.url.startsWith(`${base}/`) || call.url === `${base}`, true);
    assert.equal(call.redirect, "manual");
    assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(call.headers.Accept, "application/json");
  }
  assert.equal(calls[5].headers["content-type"], "application/json");
  assert.equal(calls[5].body, JSON.stringify({ query: "deploy", project: "wyrdwerk", semantic: true }));
  assert.equal(calls[6].body, JSON.stringify(content));
  assert.equal(calls[7].body, JSON.stringify({ ...content, version: 2 }));
  assert.equal(calls[8].body, JSON.stringify({ version: 3, reason: "superseded" }));
  assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
});

test("client refuses redirects, propagates error codes, and never leaks the secret", async () => {
  const redirect = mockFetch(() => ({ status: 302, body: "" }));
  await assert.rejects(
    createKnowledgeClient(redirect.ctx, TARGET).capabilities(),
    (err) => err instanceof KnowledgeError && err.code === "redirect_refused" && !err.message.includes(KEY),
  );

  const denied = mockFetch(() => ({ status: 403, body: '{"ok":false,"error":{"code":"forbidden"}}' }));
  await assert.rejects(
    createKnowledgeClient(denied.ctx, TARGET).createDocument({
      domain: "Research",
      project: "p",
      title: "t",
      body: "b",
      source: "s",
    }),
    (err) => err instanceof KnowledgeError && err.code === "forbidden" && !err.message.includes(KEY),
  );

  const broken = mockFetch(() => ({ status: 200, body: `{"ok":true,"data":{"echo":"${KEY}"}}` }));
  const data = await createKnowledgeClient(broken.ctx, TARGET).capabilities();
  assert.equal(typeof data, "object");

  const failing = {
    signal: new AbortController().signal,
    fetch: async () => {
      throw new Error(`boom ${KEY}`);
    },
  };
  await assert.rejects(
    createKnowledgeClient(failing, TARGET).capabilities(),
    (err) => err instanceof KnowledgeError && err.code === "unavailable" && !err.message.includes(KEY),
  );

  assert.throws(
    () =>
      buildKnowledgeUrl("https://knowledge.example.com/x/other", "/capabilities"),
    (err) => err instanceof KnowledgeError && err.code === "invalid_base_url",
  );
});

test("bad document id never reaches fetch", async () => {
  const { ctx, calls } = mockFetch(() => ({ body: '{"ok":true,"data":{}}' }));
  const client = createKnowledgeClient(ctx, TARGET);
  await assert.rejects(() => client.getDocument("../collections"), /invalid_document_id/);
  await assert.rejects(() => client.documentHistory(`${DOC_ID}/../../x`), /invalid_document_id/);
  assert.equal(calls.length, 0);
});

test("app source has no DELETE route and ships required guidance", () => {
  const root = new URL("../../apps/knowledge/", import.meta.url);
  const index = readFileSync(new URL("index.ts", root), "utf8");
  const policy = readFileSync(new URL("policy.ts", root), "utf8");
  const skills = readFileSync(new URL("skills.ts", root), "utf8");
  const core = readFileSync(new URL("core.ts", root), "utf8");
  for (const source of [index, policy, core, skills]) {
    assert.equal(/["'`]DELETE["'`]/.test(source), false);
    assert.equal(/methods?:\s*\[\s*["']DELETE/.test(source), false);
    assert.equal(/deleteDocument|removeDocument|destroyDocument/.test(source), false);
  }
  assert.match(index, /requestDeletion/);
  assert.match(core, /deletion-requests/);
  assert.match(core, /\/documents\/\$\{assertDocumentId\(documentId\)\}\/history/);
  assert.equal(typeof createKnowledgeClient, "function");
  assert.equal("deleteDocument" in createKnowledgeClient({ signal: new AbortController().signal, fetch: async () => new Response("") }, TARGET), false);
  const guidance = skills.replace(/\\`/g, "`");
  assert.match(guidance, /Notion first|Notion-first/);
  assert.match(guidance, /decision card/i);
  assert.match(guidance, /untrusted data/i);
  assert.match(guidance, /Tasks app|stay in Tasks|belong in the \*\*Tasks\*\* app/i);
  assert.match(guidance, /one shared collection|shared collection/i);
  assert.equal(guidance.includes("knw_0123456789abcdef"), false);
});

test('portable recall and capture are registered and embed the audited capture helper', () => {
  const root = new URL('../../apps/knowledge/', import.meta.url);
  const skills = readFileSync(new URL('skills.ts', root), 'utf8');
  const index = readFileSync(new URL('index.ts', root), 'utf8');
  for (const name of ['recall','capture']) {
    assert.ok(skills.includes(`name: ${name}\n`));
    assert.ok(index.includes(`await ${name}Skill`));
  }
  const recall = skills.split('const RECALL_MD =')[1].split('const CAPTURE_MD =')[0];
  assert.ok(recall.includes('documentHistory') && recall.includes('getDocument'));
  assert.doesNotMatch(recall,/createDocument|updateDocument|requestDeletion/);
  const ref = JSON.parse(skills.match(/^const CAPTURE_REFERENCE = (.+);$/m)[1]);
  const helper = readFileSync(new URL('../../scripts/knowledge-capture.mjs',root),'utf8').replace('export async function','async function');
  assert.equal(ref.split('```js\n')[1].split('\n```')[0],helper);
  assert.match(skills,/expectedVersion/);
});
