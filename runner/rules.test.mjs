// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs a small SDK that keeps the rules, then the same with one fault at a time, and expects exactly the steps named
// here to catch it. A step that no fault reaches would prove nothing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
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
    "asks.create.other-details-cancel": [6],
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
  "the header never counts": { "asks.create-and-wait.same-ask": [6], "asks.create.details": [8], "asks.create.same-ask": [7], "retry.replayed": [2] },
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
    "asks.create.other-details-cancel": [8],
    "posts.create.no-id": [1, 2],
    "posts.resolve.no-id": [1, 2],
    "runs.end.no-id": [1, 2],
    "runs.start.no-id": [1, 2],
  },
  "any new ask will do": {
    "asks.create-and-wait.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9],
    "asks.create.other-ask": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    "asks.create.other-details-cancel": [8],
  },
  "only the keys are compared": {
    "asks.create-and-wait.other-ask": [1, 2, 3, 6, 8, 9],
    "asks.create.other-ask": [1, 2, 3, 4, 16, 18, 19],
    "asks.create.other-details-cancel": [8],
  },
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
    "asks.create-and-wait.other-details": [4],
    "asks.create-and-wait.same-ask": [4, 6],
    "asks.create.details": [8],
    "asks.create.other-details-cancel": [7],
    "asks.create.same-ask": [4, 7],
    "retry.replayed": [4],
    "wait.unknown-status-with-answer": [3],
  },
  "an answer makes any status answered": { "wait.unknown-status-with-answer": [1, 2, 3] },
  "an answer is enough to approve": { "approved.for-other": [22, 23], "approved.unknown-status": [1, 2, 3, 4, 5] },
  "the details are not compared": {
    "asks.create-and-wait.other-details": [1, 2, 3, 4],
    "asks.create.other-details": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    "asks.create.other-details-cancel": [1, 2, 3, 4, 5, 6, 7],
  },
  "details nobody sent are a difference": { "asks.create.details": [9] },
  "an ask that shows no details will do": {
    "asks.create-and-wait.other-details": [1, 3],
    "asks.create.other-details": [1, 2],
    "asks.create.other-details-cancel": [1, 2, 3, 4, 5, 6, 7],
  },
  "only runs and where are compared": { "asks.create.other-details": [9, 10, 11, 12, 13, 14, 15, 16] },
  "an unknown line is a difference": { "asks.create.details": [7] },
  "a line that was not sent must be missing": { "asks.create-and-wait.details": [1, 2, 3], "asks.create.details": [2, 3, 4, 5, 6, 7, 8] },
  "the replaced ask is compared letter by letter": { "asks.create.details": [6] },
  "details are trimmed": { "asks.create.other-details": [3] },
  "details are compared in lower case": { "asks.create.other-details": [5] },
  "details are compared as Unicode sees them": { "asks.create.other-details": [6] },
  "a start of the command is enough": { "asks.create.other-details": [4] },
  "a line that is missing is no difference": { "asks.create.other-details": [8] },
  "a line that was added is no difference": { "asks.create.other-details": [10, 14] },
  "runs is checked like a line": { "asks.create.details": [4] },
  "every variation selector is refused": { "asks.create.details": [5] },
  "a line is forgotten": { "asks.create.details": [1, 6], "asks.create.other-details": [16] },
  "another ask is canceled": {
    "asks.create-and-wait.other-ask": [1],
    "asks.create.other-ask": [1, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    "asks.create.other-details-cancel": [8],
  },
  "an ask with other details stays open": {
    "asks.create-and-wait.other-details": [1, 2, 3],
    "asks.create.other-details": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    "asks.create.other-details-cancel": [1, 2, 3, 4, 5, 6],
  },
  "an ask that has ended is canceled": { "asks.create-and-wait.other-details": [4], "asks.create.other-details-cancel": [7] },
  "on_retry hears of the cancel": { "asks.create.other-details-cancel": [1, 2] },
  "the cancel has the client's tries": { "asks.create.other-details-cancel": [1] },
  "the error has the ask as it was made": {
    "asks.create-and-wait.other-details": [1, 2],
    "asks.create.other-details": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    "asks.create.other-details-cancel": [1],
  },
  "a cancel that fails is the error": { "asks.create-and-wait.other-details": [3], "asks.create.other-details-cancel": [2, 3, 4, 5, 6] },
  "the ask of a late cancel is not read": { "asks.create.other-details-cancel": [4] },
  "a late cancel may name any ask": { "asks.create.other-details-cancel": [5] },
  "approvedFor is never true": { "approved.for": [1, 2, 3, 4, 5], "asks.create-and-wait.details": [2] },
  "approvedFor takes the ask only": { "approved.for": [2], "asks.create-and-wait.details": [2] },
  "approvedFor takes one line only": { "approved.for": [5] },
  "approvedFor asks for the usual question": { "approved.for": [4], "approved.for-other": [19] },
  "approvedFor does not look at the answer": { "approved.for-other": [17, 18, 19, 20, 21, 22, 23] },
  "a changed ask is as good": { "approved.for-other": [15, 16] },
  "an ask without details is enough": { "approved.for-other": [11, 12, 13] },
  "nothing is equal to nothing": { "approved.for-other": [13, 14] },
  "approvedFor trims": { "approved.for-other": [2] },
  "approvedFor compares in lower case": { "approved.for-other": [3, 8] },
  "approvedFor passes over what nobody sees": { "approved.for-other": [4] },
  "approvedFor cuts at the first line": { "approved.for-other": [6] },
  "approvedFor compares as Unicode sees it": { "approved.for-other": [5] },
  "approvedFor does not look at the place": { "approved.for-other": [7, 8, 9, 10] },
  "a place only the ask names is passed over": { "approved.for-other": [9] },
  "a place only the caller names is passed over": { "approved.for-other": [10] },
  "approvedFor needs a place": { "approved.for": [3] },
  "approvedFor does not look at the command": { "approved.for-other": [1, 2, 3, 4, 5, 6], "asks.create-and-wait.details": [3] },
  "the line about is not checked": { "asks.create.details-line": [4, 7, 11, 15] },
  "the line where is not checked": { "asks.create.details-line": [1, 8, 12, 16] },
  "the line changes is not checked": { "asks.create.details-line": [2, 6, 9, 13] },
  "the line checks is not checked": { "asks.create.details-line": [3, 5, 10, 14] },
  "spaces at the ends are passed over": { "asks.create.details-line": [2, 3] },
  "controls are passed over": { "asks.create.details-line": [1, 4, 5, 6, 16] },
  "format characters are passed over": { "asks.create.details-line": [7, 8, 9] },
  "line separators are passed over": { "asks.create.details-line": [10] },
  "blank letters are passed over": { "asks.create.details-line": [11, 12, 13] },
  "the characters above U+E0000 are passed over": { "asks.create.details-line": [14] },
  "variation selectors are passed over": { "asks.create.details-line": [15] },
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

describe("the rules", { concurrency: 4 }, () => {
  test("an SDK that keeps the rules passes", async () => assert.deepEqual(await failing("none"), {}));

  for (const [fault, caught] of Object.entries(CAUGHT)) {
    test(`caught: ${fault}`, async () => assert.deepEqual(await failing(fault), caught));
  }
});

test("every step is reached by a fault", () => {
  const reached = new Set(Object.values(CAUGHT).flatMap((caught) => Object.entries(caught).flatMap(([id, steps]) => steps.map((n) => `${id}#${n}`))));
  const all = kit.cases.flatMap(({ data }) => stepsOf(data).map((_, i) => `${data.id}#${i + 1}`));
  assert.deepEqual(all.filter((step) => !reached.has(step)), []);
});
