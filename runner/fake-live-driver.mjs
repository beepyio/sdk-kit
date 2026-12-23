// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// A driver for the tests of the live check: it sends each op's request and passes the answer on. Its argument is a fault.
import { createInterface } from "node:readline";

const fault = process.argv[2] ?? "none";
const OPS = {
  "key.get": () => ["GET", "/v1/key"],
  "channels.list": () => ["GET", "/v1/channels"],
  "posts.create": (a) => ["POST", "/v1/posts", a.body],
  "posts.get": (a) => ["GET", `/v1/posts/${a.post_id}`],
  "posts.list": (a) => ["GET", `/v1/posts?${new URLSearchParams(a.query)}`],
  "posts.resolve": (a) => ["POST", `/v1/posts/${a.post_id}/resolve`],
  "asks.create_and_wait": (a) => ["POST", "/v1/asks", a.body],
  "runs.start": (a) => ["POST", "/v1/runs", a.body],
  "runs.update": (a) => ["PATCH", `/v1/runs/${a.run}`, a.body],
  "runs.end": (a) => ["POST", `/v1/runs/${a.run}/end`, a.body],
};
if (fault === "lacks an op") delete OPS["runs.update"];

for await (const line of createInterface({ input: process.stdin })) {
  const { cmd, id, base_url: baseUrl, kit_url: kitUrl, client, op, args } = JSON.parse(line);
  if (cmd === "hello") {
    console.log(JSON.stringify({ sdk: "python", version: "0.0.0", protocol: 1, ops: Object.keys(OPS) }));
    continue;
  }
  if (fault === "writes text") console.log(`calling with ${client.api_key}`);
  const [method, path, body] = OPS[op](args);
  const answer = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${client.api_key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: JSON.stringify(body),
  });
  const text = await answer.text();
  let result = text === "" ? null : JSON.parse(text);
  if (op === "asks.create_and_wait" && answer.ok) {
    await fetch(`${kitUrl}/__kit/sleep`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"s":0.05}' });
    result = { ask: result, end: result.status };
  }
  if (fault === "tells the key" && op === "posts.get") result.title = client.api_key;
  if (fault === "shows its environment" && op === "key.get") result.mode = process.env.BEEPY_SMOKE_KEY === undefined ? "test" : "leaked";
  const error = { type: "api", message: result?.code, status: answer.status, code: result?.code, request_id: "req_live1" };
  console.log(JSON.stringify(answer.ok ? { id, ok: true, result } : { id, ok: false, error }));
}
