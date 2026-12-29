#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Lets the kit call the published @beepyio/sdk. It passes calls on and writes back what came; it judges nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as sdk from "@beepyio/sdk";
import { createFakeBeepy, signedEvent } from "@beepyio/sdk/testing";

const { approved, BeepyApiError, BeepyNetworkError, BeepyWebhookError, createBeepy, SDK_VERSION, Webhook } = sdk;
/** Names that a version without the details of an ask does not have. */
const { approvedFor, BeepyDetailsError } = sdk;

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
  "runs.end": async (beepy, a) => {
    const { replayed, ...run } = await beepy.runs.end(a.run, a.body, keyOption(a));
    return written("Run", run, replayed);
  },
  "runs.get": async (beepy, a) => written("Run", await beepy.runs.get(a.run), false),
  "runs.update": async (beepy, a) => {
    await beepy.runs.update(a.run, a.body);
    return nothing;
  },
  "posts.get": async (beepy, a) => written("Post", await beepy.posts.get(a.post_id)),
  "posts.list": async (beepy, a) => written("Page", await beepy.posts.list(a.query)),
  "posts.retract": async (beepy, a) => {
    await beepy.posts.retract(a.post_id);
    return nothing;
  },
  "asks.list": async (beepy, a) => written("Page", await beepy.asks.list(a.query)),
  "asks.cancel": async (beepy, a) => written("Ask", await beepy.asks.cancel(a.ask_id), false),
  "channels.get": async (beepy, a) => written("Channel", await beepy.channels.get(a.channel_id)),
  request: async (beepy, a) => ({
    result: await beepy.request(a.method, a.path, { query: a.query, json: a.json, ...keyOption(a) }),
    extra_keys: [],
  }),
  "webhook.verify": async (_beepy, a, nowMs) => {
    const real = Date.now;
    Date.now = () => nowMs;
    try {
      const webhook = new Webhook(a.secret, { toleranceS: a.tolerance_s });
      return { result: await webhook.verify(Buffer.from(a.payload), a.headers), extra_keys: [] };
    } finally {
      Date.now = real;
    }
  },
  // The method takes a cursor and nothing else; what it sends for type and limit is its own.
  "channels.list": async (beepy, a) => written("Page", await beepy.channels.list(a.query ?? {})),
  approved: async (_beepy, a) => ({
    result: a.question === undefined ? approved(a.ask ?? a.result) : approved(a.ask ?? a.result, { question: a.question, option: a.option }),
    extra_keys: [],
  }),
};

if (approvedFor !== undefined) {
  OPS.approved_for = async (_beepy, a) => {
    const start = { runs: a.runs, ...(a.where === undefined ? {} : { where: a.where }) };
    const which = a.question === undefined ? [] : [{ question: a.question, option: a.option }];
    return { result: approvedFor(a.ask ?? a.result, start, ...which), extra_keys: [] };
  };
}

/** The fields beyond the type in what an error carries. */
function extraOf({ type, problem, ask }) {
  if (type === "details") return written("Ask", ask).extra_keys;
  return type === "api" && problem !== null ? written("Problem", problem).extra_keys : [];
}

/** The lines of a script, by the kit's names. */
const SCRIPT = {
  approve: (fake) => fake.approve(),
  deny: (fake) => fake.deny(),
  answer: (fake, a) => fake.answer(a.answers),
  expire: (fake) => fake.expire(),
  no_answer: (fake) => fake.noAnswer(),
  fail: (fake, a) => fake.fail(a.status, a.code),
  no_network: (fake) => fake.noNetwork(),
};
const READS = {
  sent: (fake) => fake.sent.map(({ idempotencyKey, ...request }) => ({ ...request, idempotency_key: idempotencyKey })),
  sent_posts: (fake) => fake.sentPosts,
  sent_asks: (fake) => fake.sentAsks,
};

/** `args` with each `{ result_of, field }` replaced by what that line returned. */
function filled(value, results) {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((entry) => filled(entry, results));
  if (value.result_of === undefined) {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, filled(entry, results)]));
  }
  let found = results[value.result_of - 1]?.result;
  for (const name of value.field?.split(".") ?? []) found = found?.[name];
  if (found === undefined || found === null) throw new DriverError(`line ${value.result_of} returned no ${value.field ?? "result"}`);
  return found;
}

async function playLine(fake, line, results) {
  try {
    if (line.script !== undefined) {
      SCRIPT[line.script](fake, line.args);
      return { ok: true, result: null };
    }
    if (line.read !== undefined) return { ok: true, result: READS[line.read](fake) };
    const args = filled(line.args, results);
    // The approvals need no client, and asking for it after a mistake would be one more use of the fake.
    return { ok: true, ...(await OPS[line.op](line.op.startsWith("approved") ? undefined : fake.client, args)) };
  } catch (error) {
    if (error instanceof DriverError) return { ok: false, error: { type: "driver", message: error.message } };
    const known = errorOf(error);
    return known === null ? { ok: false, error: { type: "mistake", message: error.message } } : { ok: false, error: known, extra_keys: extraOf(known) };
  }
}

OPS["testing.fake"] = async (_beepy, { steps }) => {
  const fake = createFakeBeepy();
  const results = [];
  for (const line of steps) results.push(await playLine(fake, line, results));
  return { result: results, extra_keys: [] };
};
OPS["testing.signed_event"] = async (_beepy, a) => ({ result: await signedEvent(a.secret, a.type, a.data), extra_keys: [] });

/** An error in the kit's words; null when it is none of the SDK's. */
function errorOf(error) {
  const { message } = error;
  // It is an API error too, so it is looked for first.
  if (BeepyDetailsError !== undefined && error instanceof BeepyDetailsError) {
    const { status, code, requestId, ask } = error;
    return { type: "details", message, status, code, request_id: requestId, ask };
  }
  if (error instanceof BeepyApiError) {
    const { status, code, problem, requestId, retryAfterS } = error;
    return { type: "api", message, status, code, problem, request_id: requestId, retry_after_s: retryAfterS };
  }
  if (error instanceof BeepyNetworkError) return { type: "network", message, url: error.url, reason: error.reason };
  if (error instanceof BeepyWebhookError) return { type: "webhook", message, reason: error.reason };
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
    return { ok: true, ...(await run(beepy, args, nowMs)), retries };
  } catch (error) {
    const known = errorOf(error);
    if (known === null) throw error;
    return { ok: false, error: known, extra_keys: extraOf(known), retries };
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
