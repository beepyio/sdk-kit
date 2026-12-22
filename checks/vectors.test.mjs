// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks the webhook vectors against a plain reading of the signature rules, so a vector that is wrong is found here
// and not in an SDK.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { judge } from "../runner/judge.mjs";
import { itemsOf } from "../runner/run.mjs";
import { loadKit } from "./lib/kit.mjs";

const kit = loadKit();
const fixtures = new Map(kit.fixtures.map((f) => [f.name, f.data]));
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The event, or the reason why there is none. */
function check({ secret, tolerance_s: tolerance, headers, payload }, nowMs) {
  const key = secret.replace(/^whsec_/, "");
  if (key === "" || !BASE64.test(key)) return "bad_secret";
  const named = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  const [id, time, signatures] = ["id", "timestamp", "signature"].map((name) => named.get(`webhook-${name}`));
  if (!id || !time || !signatures) return "missing_header";
  if (!/^[0-9]{1,15}$/.test(time)) return "bad_timestamp";
  if (Math.abs(nowMs / 1000 - Number(time)) > tolerance) return "timestamp_out_of_tolerance";
  const expected = createHmac("sha256", Buffer.from(key, "base64")).update(`${id}.${time}.${payload}`, "utf8").digest("base64");
  if (!signatures.split(" ").includes(`v1,${expected}`)) return "no_matching_signature";
  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return "bad_payload";
  }
  if (typeof event?.type !== "string") return "bad_payload";
  return { id, type: event.type, timestamp: event.timestamp, data: event.data, ask: event.data?.ask, run: event.data?.run };
}

for (const { id, calls } of itemsOf(kit).filter((item) => item.id.startsWith("webhook."))) {
  test(`${id} is what the signature rules give`, () => {
    for (const { title, call, expect, nowMs } of calls) {
      const got = check(call.args, nowMs);
      const answer =
        typeof got === "string"
          ? { ok: false, error: { type: "webhook", message: got, reason: got }, extra_keys: [], retries: [] }
          : { ok: true, result: got, extra_keys: [], retries: [] };
      assert.deepEqual(judge({ answer, expect, apiKey: "bpy_test_example_key", fixtures }), [], title);
    }
  });
}

test("webhook.valid shows every event type of the contract, each once", () => {
  const shown = kit.vectors.vectors.find((v) => v.id === "webhook.valid").steps.map((step) => step.expect.result.type);
  assert.deepEqual([...shown].sort(), [...kit.contract.eventTypes].sort());
});
