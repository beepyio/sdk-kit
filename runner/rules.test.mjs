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
  "the header never counts": { "asks.create-and-wait.same-ask": [6], "asks.create.same-ask": [7], "retry.replayed": [2] },
  "a 200 says nothing about a run": { "retry.replayed": [6] },
  "the last read is tried again": { "wait.last-read-one-try": [1, 2, 3] },
  "the body of a redirect is read first": { "retry.redirect-without-body": [1, 2, 3, 4, 5, 6] },
  "an empty code is a code": { "errors.empty-code": [1, 2, 3] },
  "3.0 is a wrong type": { "errors.whole-number": [1, 2, 3, 4] },
  "3.5 is cut to 3": { "errors.whole-number": [5] },
  "a long Retry-After is passed over": { "retry.retry-after-very-long": [1, 2, 3, 4], "wait.retry-after-very-long": [1, 2] },
  "a long Retry-After overflows": { "retry.retry-after-very-long": [1, 2, 3], "wait.retry-after-very-long": [1, 2] },
  "the answer to a write needs no ID": {
    "asks.create-and-wait.no-id": [1, 2],
    "asks.create.no-id": [1, 2],
    "posts.create.no-id": [1, 2],
    "posts.resolve.no-id": [1, 2],
    "runs.end.no-id": [1, 2],
    "runs.start.no-id": [1, 2],
  },
  "any object is a written one": {
    "asks.create-and-wait.no-id": [1, 2, 3],
    "asks.create-and-wait.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9],
    "asks.create.no-id": [1, 2, 3],
    "asks.create.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    "posts.create.no-id": [1, 2],
    "posts.resolve.no-id": [1, 2],
    "runs.end.no-id": [1, 2],
    "runs.start.no-id": [1, 2],
  },
  "any new ask will do": {
    "asks.create-and-wait.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9],
    "asks.create.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
  },
  "only the keys are compared": { "asks.create-and-wait.other-ask": [1, 2, 3, 6, 8, 9], "asks.create.other-ask": [1, 2, 3, 4, 16, 18, 19] },
  "only the title is compared": { "asks.create-and-wait.other-ask": [4, 5, 7], "asks.create.other-ask": [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17] },
  "titles are compared as they are": { "asks.create-and-wait.same-ask": [1, 2, 7], "asks.create.same-ask": [1, 2, 8] },
  "only ASCII spaces are passed over": { "asks.create-and-wait.same-ask": [7], "asks.create.same-ask": [8] },
  "only the ASCII characters of a title are compared": { "asks.create-and-wait.other-ask": [9], "asks.create.other-ask": [19] },
  "titles are compared by their letters": { "asks.create-and-wait.other-ask": [3], "asks.create.other-ask": [3, 4] },
  "a title needs an ASCII character": { "asks.create-and-wait.same-ask": [3], "asks.create.same-ask": [3] },
  "the order of the keys does not matter": { "asks.create.other-ask": [7, 11] },
  "keys are compared in lower case": { "asks.create.other-ask": [14] },
  "keys are trimmed": { "asks.create.other-ask": [15] },
  "labels are compared": { "asks.create-and-wait.same-ask": [5], "asks.create.same-ask": [5] },
  "no options are not an empty list": { "asks.create.same-ask": [6] },
  "a new ask must be pending": {
    "asks.create-and-wait.same-ask": [4, 6],
    "asks.create.same-ask": [4, 7],
    "retry.replayed": [4],
    "wait.unknown-status-with-answer": [3],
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
