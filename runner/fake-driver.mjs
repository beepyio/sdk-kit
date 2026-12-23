// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// A driver for the runner's own tests: it can only create a post, and has one fault when its argument names one.
import { createInterface } from "node:readline";

const fault = process.argv[2] ?? "none";
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
let calls = 0;

async function createPost({ base_url, client, args }) {
  const answer = await fetch(`${base_url}/v1/posts`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${client.api_key}`,
      "user-agent": "beepy-sdk-python/0.0.0 python/3.14",
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify(fault === "sends more" ? { ...args.body, tone: "neutral" } : args.body),
  });
  return answer.json();
}

const HELLO = { sdk: "python", version: "0.0.0", protocol: 1, ops: ["posts.create"] };
const HELLOS = {
  "old protocol": { ...HELLO, protocol: 0 },
  "unknown op": { ...HELLO, ops: ["posts.make"] },
  "shows args": { ...HELLO, ops: ["approved"] },
  "unknown sdk": { ...HELLO, sdk: "cobol", version: "one" },
};

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.cmd === "hello") {
    write(HELLOS[fault] ?? HELLO);
    continue;
  }
  calls += 1;
  if (fault === "ends") process.exit(3);
  if (fault === "never answers") continue;
  if (fault === "writes text") process.stdout.write("creating the post\n");
  if (fault === "own fault") {
    write({ id: message.id, ok: false, error: { type: "driver", message: "no idea" }, extra_keys: [], retries: [] });
    continue;
  }
  if (fault === "shows args") {
    write({ id: message.id, ok: true, result: message.args, extra_keys: [], retries: [] });
    continue;
  }
  const result = await createPost(message);
  if (fault === "drops a field") delete result.priority;
  if (fault === "tells the key") result.title = `sent with ${message.client.api_key}`;
  const answer = { id: message.id, ok: true, result, replayed: false, extra_keys: [], retries: [] };
  if (fault === "wrong id") answer.id = "another";
  if (fault === "no lists") {
    delete answer.extra_keys;
    delete answer.retries;
  }
  write(answer);
  if (fault === "answers twice") write(answer);
}
if (fault === "ends badly") process.exit(4);
if (fault === "reads the environment") process.stderr.write(`${process.env.BEEPY_API_KEY}\n`);
