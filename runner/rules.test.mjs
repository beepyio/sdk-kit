// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs a small SDK that keeps the rules, then the same with one fault at a time, and expects exactly the steps named
// here to catch it. A step that no fault reaches would prove nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadKit, stepsOf } from "../checks/lib/kit.mjs";
import { runKit } from "./run.mjs";

const DRIVER = fileURLToPath(new URL("fake-sdk-driver.mjs", import.meta.url));

/** For each fault the cases that catch it, with the numbers of their steps. */
const CAUGHT = {
  "any 2xx is done": {
    "key.revoke.other-status": [1, 2, 3],
    "posts.retract.other-status": [1, 2, 3],
    "runs.heartbeat.other-status": [1, 2, 3],
    "runs.update.other-status": [1, 2, 3],
  },
  "any ask will do": {
    "asks.cancel.other-id": [1, 2, 3],
    "asks.get.other-id": [1, 2, 3],
    "asks.wait.other-id": [1, 2, 3],
    "wait.other-id": [1, 2, 3, 4, 5, 7, 8],
  },
  "an ask without an ID will do": {
    "asks.cancel.other-id": [2, 3],
    "asks.get.other-id": [2, 3],
    "asks.wait.other-id": [2, 3],
    "wait.other-id": [2, 5],
  },
  "IDs are compared letter by letter": {
    "asks.cancel.other-id": [4],
    "asks.get.other-id": [4],
    "asks.wait.other-id": [4],
    "wait.other-id": [6, 9],
  },
  "the ask in a problem is compared": { "asks.cancel.other-id": [5] },
  "the header counts with any key": { "retry.in-progress": [1], "retry.replayed": [1, 3, 4, 5, 7] },
  "the header never counts": { "retry.replayed": [2] },
  "a 200 says nothing about a run": { "retry.replayed": [6] },
  "the last read is tried again": { "wait.last-read-one-try": [1, 2, 3] },
  "the body of a redirect is read first": { "retry.redirect-without-body": [1, 2, 3, 4, 5, 6] },
  "an empty code is a code": { "errors.empty-code": [1, 2, 3] },
  "3.0 is a wrong type": { "errors.whole-number": [1, 2, 3, 4] },
  "3.5 is cut to 3": { "errors.whole-number": [5] },
  "a long Retry-After is passed over": { "retry.retry-after-very-long": [1, 2, 3, 4], "wait.retry-after-very-long": [1, 2] },
  "a long Retry-After overflows": { "retry.retry-after-very-long": [1, 2, 3], "wait.retry-after-very-long": [1, 2] },
  "the answer to a write needs no ID": {
    "asks.create-and-wait.no-id": [1, 2, 3],
    "asks.create.no-id": [1, 2, 3],
    "posts.create.no-id": [1, 2],
    "posts.resolve.no-id": [1, 2],
    "runs.end.no-id": [1, 2],
    "runs.start.no-id": [1, 2],
  },
  "an answer makes any status answered": { "wait.unknown-status-with-answer": [1, 2, 3] },
  "an answer is enough to approve": { "approved.unknown-status": [1, 2, 3, 4, 5] },
};

const ids = new Set(Object.values(CAUGHT).flatMap(Object.keys));
const whole = loadKit();
const kit = { ...whole, cases: whole.cases.filter((c) => ids.has(c.data.id)), vectors: { vectors: [] } };

/** The steps that fail with this fault, by case. */
async function failing(fault) {
  const { results, faults } = await runKit({ kit, command: `"${process.execPath}" "${DRIVER}" "${fault}"` });
  assert.deepEqual(faults, []);
  assert.equal(results.length, ids.size);
  const failed = results.filter((r) => r.state !== "passed");
  return Object.fromEntries(failed.map((r) => [r.id, [...new Set(r.why.map((text) => Number(/^#(\d+) /.exec(text)?.[1] ?? 1)))]]));
}

test("an SDK that keeps the rules passes", async () => assert.deepEqual(await failing("none"), {}));

for (const [fault, caught] of Object.entries(CAUGHT)) {
  test(`caught: ${fault}`, async () => assert.deepEqual(await failing(fault), caught));
}

test("every step is reached by a fault", () => {
  const reached = new Set(Object.values(CAUGHT).flatMap((caught) => Object.entries(caught).flatMap(([id, steps]) => steps.map((n) => `${id}#${n}`))));
  const all = kit.cases.flatMap(({ data }) => stepsOf(data).map((_, i) => `${data.id}#${i + 1}`));
  assert.deepEqual(all.filter((step) => !reached.has(step)), []);
});
