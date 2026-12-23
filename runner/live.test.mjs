// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs the live check against a small made-up API: it passes when all is well and stops the release when anything is not.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runLive } from "./live.mjs";

const KEY = "bpy_test_example_live_check";
const DRIVER = fileURLToPath(new URL("fake-live-driver.mjs", import.meta.url));
const LIVE = fileURLToPath(new URL("live.mjs", import.meta.url));
const command = (fault = "none") => `"${process.execPath}" "${DRIVER}" "${fault}"`;

let requests = [];
/** Changes one answer: `"METHOD /path"` → a status and a body. */
let changed = {};
let api;
let baseUrl;

before(async () => {
  const post = { id: "p1", dry_run: true, title: "SDK release check" };
  let text;
  let runKey;
  let ask;
  api = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const sent = body === "" ? undefined : JSON.parse(body);
    const at = `${request.method} ${request.url.split("?")[0]}`;
    requests.push({ at, authorization: request.headers.authorization });
    if (at === "POST /v1/posts") text = sent.text;
    if (at === "POST /v1/runs") runKey = sent.run_key;
    if (at === "POST /v1/asks") ask = { title: sent.title, questions: sent.questions };
    const [status, answer] = changed[at] ?? {
      "GET /v1/key": [200, { mode: "test", default_channel: null }],
      "GET /v1/channels": [200, { data: [{ id: "c1" }], next_cursor: null }],
      "POST /v1/posts": [201, { ...post, text }],
      "GET /v1/posts/p1": [200, { ...post, text }],
      "GET /v1/posts": [200, { data: [post], next_cursor: null }],
      "POST /v1/posts/p1/resolve": [200, { ...post, status: "resolved" }],
      "POST /v1/asks": [201, { ...ask, id: "a1", status: "answered", answer: { answers: { confirm: { options: ["approve"] } } } }],
      "POST /v1/runs": [201, { id: "r1", run_key: runKey, dry_run: true, status: "running" }],
      "PATCH /v1/runs/r1": [202, undefined],
      "POST /v1/runs/r1/end": [200, { id: "r1", status: "succeeded" }],
    }[at];
    response.writeHead(status, { "content-type": "application/json", connection: "close" });
    response.end(answer === undefined ? "" : JSON.stringify(answer));
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${api.address().port}`;
});
after(() => api.close());

const run = async ({ fault, apiKey = KEY, change = {} } = {}) => {
  requests = [];
  changed = change;
  const ops = [];
  const made = await runLive({ command: command(fault), apiKey, baseUrl, onCall: (op) => ops.push(op), limits: { hello: 10_000, answer: 10_000 } });
  return { made, ops };
};

test("ten calls pass, each with the key", async () => {
  const { made, ops } = await run();
  assert.equal(made, 10);
  assert.equal(new Set(ops).size, 10);
  assert.equal(requests.length, 10);
  assert.ok(requests.every((r) => r.authorization === `Bearer ${KEY}`));
});

test("the driver's environment does not hold the key", async () => {
  process.env.BEEPY_SMOKE_KEY = KEY;
  try {
    await run({ fault: "shows its environment" });
  } finally {
    delete process.env.BEEPY_SMOKE_KEY;
  }
});

for (const [what, options, says, calls] of [
  ["no key", { apiKey: undefined }, /the secret BEEPY_SMOKE_KEY is missing/, 0],
  ["an empty key", { apiKey: " \n" }, /the secret BEEPY_SMOKE_KEY is missing/, 0],
  ["a live key", { apiKey: "bpy_live_example_live_check" }, /is not a test key .* No call was made/, 0],
  ["a key the API calls live", { change: { "GET /v1/key": [200, { mode: "live" }] } }, /key\.get: the API does not call this a test key/, 1],
  ["a refused key", { change: { "GET /v1/key": [401, { code: "invalid_api_key", title: "x" }] } }, /key\.get: api error 401 invalid_api_key, request req_live1/, 1],
  ["a key without a channel", { change: { "GET /v1/channels": [200, { data: [] }] } }, /the key reaches no channel/, 2],
  ["a post that would be delivered", { change: { "POST /v1/posts": [201, { id: "p1" }] } }, /the post is not marked dry_run/, 3],
  ["a plan without asks", { change: { "POST /v1/asks": [403, { code: "plan_required", title: "x" }] } }, /asks\.create_and_wait: api error 403 plan_required/, 7],
  ["an API that is down", { change: { "POST /v1/runs/r1/end": [503, { code: "service_unavailable", title: "x" }] } }, /runs\.end: api error 503/, 10],
  ["a driver without an op", { fault: "lacks an op" }, /the driver has no runs\.update/, 0],
  ["the key in an answer", { fault: "tells the key" }, /posts\.get: the API key is in the answer/, 4],
  ["a driver that writes text", { fault: "writes text" }, /the driver broke/, undefined],
]) {
  test(`${what} stops the release`, async () => {
    await assert.rejects(run("apiKey" in options && options.apiKey === undefined ? { ...options, apiKey: "" } : options), (error) => {
      assert.match(error.message, says);
      assert.ok(!error.message.includes("example_live_check"), "the text holds the key");
      return true;
    });
    if (calls !== undefined) assert.equal(requests.length, calls);
  });
}

test("an error shows no text of the answer", async () => {
  const change = { "GET /v1/key": [403, { code: "for Dana <dana@example.com>", title: "x" }] };
  await assert.rejects(run({ change }), (error) => error.message === "key.get: api error 403 ?, request req_live1");
});

test("the command fails without the secret, and says what to do", () => {
  const { BEEPY_SMOKE_KEY: _, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [LIVE, "--driver", command()], { env, encoding: "utf8" });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /the secret BEEPY_SMOKE_KEY is missing: add a test key .* "release" environment[\s\S]*stopped the release/);
});
