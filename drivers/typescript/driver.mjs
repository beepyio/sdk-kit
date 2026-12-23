#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Lets the kit call the published @beepyio/sdk. It passes calls on and writes back what came; it judges nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { approved, BeepyApiError, BeepyNetworkError, createBeepy, SDK_VERSION } from "@beepyio/sdk";

/** The driver could not do its work; never the SDK's doing. */
class DriverError extends Error {}

const kitDir = process.env.BEEPY_KIT_DIR;
if (kitDir === undefined) throw new DriverError("BEEPY_KIT_DIR is not set: the runner starts this driver");
const models = JSON.parse(readFileSync(join(kitDir, "interface/models.json"), "utf8"));
const knownFields = new Map([...models.returned, ...models.ours].map((t) => [t.name, t.fields.map((f) => f.name)]));

/**
 * An object as the kit wants it. This SDK returns the API's objects as they came, with unknown fields in place, so the
 * fields beyond the type are its `extra`.
 */
const written = (type, value, replayed) => ({
  result: value,
  ...(replayed === undefined ? {} : { replayed }),
  extra_keys: Object.keys(value ?? {}).filter((name) => !knownFields.get(type).includes(name)),
});
const nothing = { result: null, extra_keys: [] };
const withReplayed = (type, { data, replayed }) => written(type, data, replayed);

const keyOption = (args) => (args.idempotency_key === undefined ? {} : { idempotencyKey: args.idempotency_key });
const waitOption = (args) => (args.timeout_s === undefined ? {} : { timeoutMs: args.timeout_s * 1000 });
const waited = ({ ask, end, replayed }) => ({ ...written("Ask", ask, replayed), result: { ask, end } });

/** The ops this SDK has a method for. */
const OPS = {
  "key.get": async (beepy) => written("KeyInfo", await beepy.key.get()),
  "key.revoke": async (beepy) => {
    await beepy.key.revoke();
    return nothing;
  },
  "posts.create": async (beepy, a) => withReplayed("PostWriteResult", await beepy.posts.create(a.body, keyOption(a))),
  // Wrapped like a write, though the call takes no key: `replayed` is not part of the type, so it is left out.
  "posts.resolve": async (beepy, a) => written("Post", (await beepy.posts.resolve(a.post_id)).data),
  "asks.create": async (beepy, a) => withReplayed("Ask", await beepy.asks.create(a.body, keyOption(a))),
  "asks.get": async (beepy, a) => written("Ask", await beepy.asks.get(a.ask_id)),
  "asks.wait": async (beepy, a) => {
    const { ask, retryAfterS } = await beepy.asks.wait(a.ask_id);
    return written("Ask", { ...ask, retry_after_s: retryAfterS });
  },
  // Nothing is made here, so this SDK's result has no `replayed`; the kit's has one, and it is false.
  "asks.wait_for_answer": async (beepy, a) =>
    waited({ ...(await beepy.asks.waitForAnswer(a.ask_id, waitOption(a))), replayed: false }),
  "asks.create_and_wait": async (beepy, a) =>
    waited(await beepy.asks.createAndWait(a.body, { ...keyOption(a), ...waitOption(a) })),
  "runs.start": async (beepy, a) => withReplayed("Run", await beepy.runs.start(a.body, keyOption(a))),
  "runs.heartbeat": async (beepy, a) => {
    await beepy.runs.heartbeat(a.run);
    return nothing;
  },
  "runs.end": async (beepy, a) => written("Run", await beepy.runs.end(a.run, a.body, keyOption(a))),
  // The method takes a cursor and nothing else; what it sends for type and limit is its own.
  "channels.list": async (beepy, a) => written("Page", await beepy.channels.list(a.query?.cursor)),
  approved: async (_beepy, a) => ({
    result: a.question === undefined ? approved(a.ask ?? a.result) : approved(a.ask ?? a.result, { question: a.question, option: a.option }),
    extra_keys: [],
  }),
};

/** An error in the kit's words; null when it is none of the SDK's. */
function errorOf(error) {
  const { message } = error;
  if (error instanceof BeepyApiError) {
    const { status, code, problem, requestId, retryAfterS } = error;
    return { type: "api", message, status, code, problem, request_id: requestId, retry_after_s: retryAfterS };
  }
  if (error instanceof BeepyNetworkError) return { type: "network", message, url: error.url, reason: error.reason };
  if (error instanceof TypeError) return { type: "config", message };
  return null;
}

async function call({ base_url: baseUrl, kit_url: kitUrl, client, now_ms: startMs, op, args }) {
  const run = Object.hasOwn(OPS, op) ? OPS[op] : undefined;
  if (run === undefined) throw new DriverError(`no op ${op}`);
  let nowMs = startMs;
  const retries = [];

  const sleep = async (ms) => {
    const answer = await fetch(`${kitUrl}/__kit/sleep`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ s: ms / 1000 }),
    }).catch((error) => {
      throw new DriverError(`the kit's sleep failed: ${error.message}`);
    });
    if (!answer.ok) throw new DriverError(`the kit's sleep answered ${answer.status}`);
    nowMs = (await answer.json()).now_ms;
  };
  const onRetry = (error, waitS, nextTry) => {
    const { type, status, code, reason } = errorOf(error) ?? {};
    retries.push({ type, status, code, reason, wait_s: waitS, next_try: nextTry });
  };

  try {
    const beepy = createBeepy({
      apiKey: client.api_key,
      baseUrl,
      ...(client.timeout_s === undefined ? {} : { timeoutMs: client.timeout_s * 1000 }),
      ...(client.max_tries === undefined ? {} : { maxTries: client.max_tries }),
      ...(client.user_agent === undefined ? {} : { userAgent: client.user_agent }),
      sleep,
      now: () => nowMs,
      onRetry,
    });
    return { ok: true, ...(await run(beepy, args)), retries };
  } catch (error) {
    const known = errorOf(error);
    if (known === null) throw error;
    const extra = known.type === "api" && known.problem !== null ? written("Problem", known.problem).extra_keys : [];
    return { ok: false, error: known, extra_keys: extra, retries };
  }
}

async function answer(message) {
  if (message.cmd === "hello") return { sdk: "ts", version: SDK_VERSION, protocol: 1, ops: Object.keys(OPS) };
  try {
    return { id: message.id, ...(await call(message)) };
  } catch (error) {
    return { id: message.id, ok: false, error: { type: "driver", message: String(error?.message ?? error) } };
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  process.stdout.write(`${JSON.stringify(await answer(JSON.parse(line)))}\n`);
}
