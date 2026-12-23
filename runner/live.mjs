#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The check right before a release: ten calls to the real API through the SDK's own driver, with a test key, which delivers
// nothing. It stops at the first thing that is wrong. Its output is public, so it shows no key, no name and no text of an
// answer: only the op, and of an error its type, status, code and request ID.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { isMain, KIT_ROOT } from "../checks/lib/kit.mjs";
import { DriverBroken, startDriver } from "./driver-process.mjs";
import { holdsKey } from "./judge.mjs";

export const KEY_NAME = "BEEPY_SMOKE_KEY";
const API = "https://api.beepy.io";
const PROTOCOL = 1;
const CALLS = 10;
const LIMITS_MS = { hello: 300_000, answer: 120_000 };
const TITLE = "SDK release check";

class LiveError extends Error {}

/**
 * The ten calls, in order. `args` may use what earlier calls returned; `wrong` says what is not as it must be, or gives
 * nothing. A text here never quotes an answer.
 */
const callsFor = (id) => [
  {
    op: "key.get",
    args: () => ({}),
    // Before anything is written: with a live key the next calls would reach people.
    wrong: (r) => r.mode !== "test" && "the API does not call this a test key",
  },
  {
    op: "channels.list",
    args: () => ({}),
    wrong: (r) => !(r.data?.length > 0) && "the key reaches no channel",
  },
  {
    op: "posts.create",
    args: (got) => ({ body: { title: TITLE, text: id, channel_id: channelOf(got) } }),
    wrong: (r) => (r.dry_run !== true ? "the post is not marked dry_run" : r.text !== id && "the post has another text"),
  },
  {
    op: "posts.get",
    args: (got) => ({ post_id: got["posts.create"].id }),
    wrong: (r, got) => r.id !== got["posts.create"].id && "another post came back",
  },
  {
    op: "posts.list",
    args: (got) => ({ query: { channel_id: channelOf(got), limit: 1 } }),
    wrong: (r) => r.data?.length !== 1 && "the page does not hold one post",
  },
  {
    op: "posts.resolve",
    args: (got) => ({ post_id: got["posts.create"].id }),
    wrong: (r) => r.status !== "resolved" && "the post is not resolved",
  },
  {
    op: "asks.create_and_wait",
    args: (got) => ({
      body: {
        title: TITLE,
        channel_id: channelOf(got),
        questions: [{ key: "confirm", options: [{ key: "approve", label: "Approve", recommended: true }, { key: "deny", label: "Deny" }] }],
        test_outcome: { after_s: 1 },
      },
      timeout_s: 60,
    }),
    wrong: (r) => (r.end !== "answered" ? "the ask was not answered" : r.ask?.answer?.answers?.confirm?.options?.[0] !== "approve" && "the answer is another one"),
  },
  {
    op: "runs.start",
    args: (got) => ({ body: { run_key: id, title: TITLE, channel_id: channelOf(got) } }),
    wrong: (r) => (r.dry_run !== true ? "the run is not marked dry_run" : r.run_key !== id && "the run has another key"),
  },
  {
    op: "runs.update",
    args: (got) => ({ run: got["runs.start"].id, body: { progress: 50 } }),
    wrong: () => null,
  },
  {
    op: "runs.end",
    args: (got) => ({ run: got["runs.start"].id, body: { result: "succeeded" } }),
    wrong: (r) => r.status !== "succeeded" && "the run did not succeed",
  },
];

const channelOf = (got) => got["key.get"].default_channel?.id ?? got["channels.list"].data[0].id;

/** Where the driver's sleep goes: here it takes real time, and the clock is the real one. */
async function startClock() {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    let s;
    try {
      ({ s } = JSON.parse(text));
    } catch {
      // Answered with 400 below.
    }
    const ok = request.method === "POST" && request.url === "/__kit/sleep" && typeof s === "number" && s >= 0;
    if (ok) await wait(s * 1000);
    response.writeHead(ok ? 200 : 400, { "content-type": "application/json", connection: "close" });
    response.end(JSON.stringify({ now_ms: Date.now() }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** An error without its message, which could hold anything. */
function errorText({ type, status, code, request_id: requestId, reason } = {}) {
  const word = (v) => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : "?");
  if (type === "api") return `api error ${Number(status)} ${word(code)}, request ${word(requestId)}`;
  if (type === "network") return `network error ${word(reason)}`;
  return `${word(type)} error`;
}

/**
 * Makes the ten calls. Throws a LiveError at the first thing that is wrong; returns the number of calls made.
 * `baseUrl` is there for the kit's own tests, the command line cannot change it.
 */
export async function runLive({ command, apiKey, baseUrl = API, kitDir = KIT_ROOT, onCall = () => {}, limits = LIMITS_MS }) {
  const key = (apiKey ?? "").trim();
  if (key === "") {
    throw new LiveError(`the secret ${KEY_NAME} is missing: add a test key under that name to the "release" environment of this repository`);
  }
  if (!key.startsWith("bpy_test_")) throw new LiveError(`${KEY_NAME} is not a test key (bpy_test_…). No call was made`);

  const clock = await startClock();
  // The key goes to the driver in each call; its environment has none, so an SDK that prints its environment shows none.
  const driver = startDriver(command, { BEEPY_KIT_DIR: kitDir, [KEY_NAME]: undefined, BEEPY_API_KEY: undefined, BEEPY_API_URL: undefined });
  let made = 0;
  let failure = null;
  try {
    const hello = await driver.ask({ cmd: "hello" }, limits.hello);
    if (hello.protocol !== PROTOCOL) throw new LiveError(`the driver does not speak protocol ${PROTOCOL}`);
    const calls = callsFor(`sdk-check-${randomUUID()}`);
    const missing = calls.filter(({ op }) => !hello.ops?.includes(op)).map(({ op }) => op);
    if (missing.length > 0) throw new LiveError(`the driver has no ${missing.join(", ")}`);

    const got = {};
    for (const { op, args, wrong } of calls) {
      const id = `live.${op}`;
      const answer = await driver.ask(
        { cmd: "call", id, base_url: baseUrl, kit_url: clock.url, client: { api_key: key }, now_ms: Date.now(), op, args: args(got) },
        limits.answer,
      );
      made += 1;
      if (holdsKey(answer, key)) throw new LiveError(`${op}: the API key is in the answer`);
      if (answer.id !== id) throw new LiveError(`${op}: the driver answered for another call`);
      if (answer.ok !== true) throw new LiveError(`${op}: ${errorText(answer.error)}`);
      const why = wrong(answer.result ?? {}, got);
      if (why) throw new LiveError(`${op}: ${why}`);
      got[op] = answer.result;
      onCall(op);
    }
    if (made !== CALLS) throw new LiveError(`${made} calls were made, not ${CALLS}`);
  } catch (error) {
    // What a broken driver wrote may be anything, so its text stays out.
    failure = error instanceof DriverBroken ? new LiveError("the driver broke: it ended, was too slow, or wrote something that is no answer") : error;
  }
  const wrongEnd = await driver.close(10_000);
  await clock.close();
  if (failure === null && wrongEnd !== null) failure = new LiveError("the driver did not end well");
  if (failure !== null) throw failure;
  return made;
}

if (isMain(import.meta.url)) {
  let command;
  try {
    command = parseArgs({ options: { driver: { type: "string" } } }).values.driver;
  } catch {
    // The usage below says what is allowed.
  }
  if (command === undefined) {
    console.error(`${KEY_NAME}=… node runner/live.mjs --driver "<command>"`);
    process.exitCode = 2;
  } else {
    try {
      const made = await runLive({ command, apiKey: process.env[KEY_NAME], onCall: (op) => console.log(`ok       ${op}`) });
      console.log(`\nlive check: ${made} calls, all as expected; nothing was delivered`);
    } catch (error) {
      if (!(error instanceof LiveError)) throw error;
      console.error(`FAIL     ${error.message}\n\nThe live check stopped the release.`);
      process.exitCode = 1;
    }
  }
}
