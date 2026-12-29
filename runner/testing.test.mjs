// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Plays the cases of the test helper on a small helper that keeps the rules, then with one fault at a time, and expects
// exactly the lines named here to catch it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadKit, stepsOf } from "../checks/lib/kit.mjs";
import { runKit } from "./run.mjs";

const DRIVER = fileURLToPath(new URL("fake-sdk-driver.mjs", import.meta.url));

/** For each fault the cases that catch it. `2.3` is line 3 of step 2, `2` a step that is a call of its own. */
const CAUGHT = {
  "a new fake lists old requests": {
    "testing.approve": "1.4 1.5 1.6 2.8",
    "testing.deny": "1.4",
    "testing.details": "1.5",
    "testing.fail": "1.3 2.3 2.4 2.5 3.5",
    "testing.fail-after-answer": "1.6 2.8",
    "testing.no-answer": "1.4",
    "testing.no-network": "1.4 1.5 1.6",
    "testing.nothing-sent": "1.2 1.3 1.4 2.4",
    "testing.posts-and-runs": "1.6 1.7 2.7 4.6",
  },
  "the client has another address": { "testing.fail-after-answer": "1.5 3.3", "testing.no-network": "1.2 1.3" },
  "a line after a failure line is taken": { "testing.wrong-script": "6.2 6.3 7.2 7.3" },
  "deny approves": { "testing.deny": "1.2 1.3", "testing.fail-after-answer": "2.6", "testing.order": "1.8 1.10", "testing.wrong-script": "5.2" },
  "approve denies": {
    "testing.approve": "1.2 1.3 2.4 2.5 2.6 2.7",
    "testing.details": "1.3",
    "testing.fail-after-answer": "1.3 1.4",
    "testing.order": "1.9 2.3 3.4",
    "testing.second-ask": "1.2 2.4",
  },
  "a line goes to an ask that waits": { "testing.order": "3.4 3.5" },
  "fail takes any status": { "testing.wrong-script": "8.1 8.2 9.1 9.2" },
  "fail takes an empty code": { "testing.wrong-script": "10.1 10.2" },
  "a list holds every request": {
    "testing.approve": "1.6",
    "testing.fail-after-answer": "2.8",
    "testing.fail": "2.5",
    "testing.no-network": "1.5 1.6",
    "testing.posts-and-runs": "1.7",
  },
  "a list shows the title only": {
    "testing.approve": "1.5",
    "testing.deny": "1.4",
    "testing.details": "1.5",
    "testing.fail": "2.4",
    "testing.fail-after-answer": "2.8",
    "testing.no-answer": "1.4",
    "testing.no-network": "1.6",
    "testing.posts-and-runs": "1.7",
  },
  "a mistake does not name the fix": {
    "testing.order": "3.5",
    "testing.second-ask": "1.3 1.4 2.5",
    "testing.unknown-call": "1.1 1.2 2.1 2.2 3.1 3.2 4.1 4.2 5.1 5.2 6.1 6.2",
    "testing.unscripted": "1.1 1.2 1.3 1.4 1.5 2.2 2.3 3.2 3.3 4.2 4.3",
    "testing.wrong-script": "1.2 1.3 2.2 2.3 3.2 4.2 5.2",
  },
  "a mistake is an error of the SDK": {
    "testing.order": "3.5",
    "testing.second-ask": "1.3 1.4 2.5",
    "testing.unknown-call": "1.1 1.2 2.1 2.2 3.1 3.2 4.1 4.2 5.1 5.2 6.1 6.2 7.1 7.2",
    "testing.unscripted": "1.1 1.2 1.3 1.4 1.5 2.2 2.3 3.2 3.3 4.2 4.3",
    "testing.wrong-script": "1.2 1.3 2.2 2.3 3.2 4.2 5.2 6.2 6.3 7.2 7.3 8.1 8.2 9.1 9.2 10.1 10.2",
  },
  "a mistake is raised once": {
    "testing.second-ask": "1.4",
    "testing.unknown-call": "1.2 2.2 3.2 4.2 5.2 6.2 7.2",
    "testing.unscripted": "1.2 1.3 1.4 1.5 2.3 3.3 4.3",
    "testing.wrong-script": "1.3 2.3",
  },
  "every ID is the same": { "testing.order": "1.8 1.9 1.10 3.5", "testing.posts-and-runs": "1.2 1.3 1.4 1.6", "testing.second-ask": "2.4" },
  "a path is shown decoded": { "testing.posts-and-runs": "2.7" },
  "the key is not shown": {
    "testing.approve": "1.4 2.8",
    "testing.fail-after-answer": "1.6 2.8",
    "testing.fail": "1.3 2.3 2.4 3.5",
    "testing.no-network": "1.4 1.5 1.6",
    "testing.posts-and-runs": "1.6 2.7",
  },
  "reads are listed": {
    "testing.approve": "1.4 2.8",
    "testing.fail-after-answer": "1.6",
    "testing.fail": "3.5",
    "testing.nothing-sent": "2.4",
    "testing.posts-and-runs": "1.6 2.7",
  },
  "every try is listed": { "testing.fail-after-answer": "1.6 2.8", "testing.fail": "2.3 2.4", "testing.no-network": "1.4 1.5 1.6" },
  "a failed call is not listed": { "testing.fail-after-answer": "1.6 2.8", "testing.fail": "1.3 2.3 2.4 3.5", "testing.no-network": "1.4 1.5 1.6" },
  "a failure has a code of its own": {
    "testing.fail-after-answer": "2.5 2.7",
    "testing.fail": "1.2 2.2 3.2 3.3 3.4",
    "testing.nothing-sent": "2.2 2.3",
  },
  "a failure does not wait for the ask lines": { "testing.fail-after-answer": "1.3 1.4 2.3 2.4 2.6" },
  "a failure lets writes for asks pass": { "testing.fail-after-answer": "2.5 2.7" },
  "a failure ends the reads of an ask": { "testing.fail-after-answer": "1.3 1.4 2.6" },
  "an unknown request gets an empty answer": { "testing.unknown-call": "1.1 1.2 2.1 2.2 3.1 3.2 4.1 4.2 5.1 5.2 6.1 6.2 7.1 7.2" },
  // The client itself refuses a new ask without its title, so every line that needs the ask fails.
  "what was sent does not come back": {
    "testing.answer": "1.2 1.3 1.4 1.5 2.2 2.3",
    "testing.approve": "1.2 1.3 2.2 2.3 2.4 2.5 2.6 2.7",
    "testing.deny": "1.2 1.3",
    "testing.details": "1.2 1.3 1.4",
    "testing.expire": "1.2 1.3",
    "testing.fail-after-answer": "1.3 1.4 2.3 2.4 2.6 3.1 3.3",
    "testing.no-answer": "1.2 1.3 2.2 2.3 2.4 2.5 2.6",
    "testing.order": "1.4 1.5 1.6 1.7 1.8 1.9 1.10 2.1 2.3 3.1 3.3 3.4 3.5",
    "testing.posts-and-runs": "1.1 1.2 1.3 1.4 2.1 2.2 2.3 2.4 2.5 2.6 2.7 2.8 3.2 3.3 3.4 3.5 3.6 3.7 3.8",
    "testing.second-ask": "1.2 1.3 1.4 2.2 2.3 2.4 2.5",
    "testing.unscripted": "1.1 1.2 1.3 1.4 1.5 2.1 2.2 2.3 3.1 3.2 3.3 4.1 4.2 4.3",
    "testing.wrong-script": "1.2 1.3 2.2 2.3 3.2 4.2 5.2",
  },
  "a write needs a known ID": { "testing.posts-and-runs": "4.1 4.2 4.3 4.4 4.5 4.6" },
  "a write that returns nothing is a 200": { "testing.posts-and-runs": "1.5 4.2" },
  "a run is found by its ID only": { "testing.posts-and-runs": "2.3 2.4 2.5 2.6 2.7 2.8" },
  "a resolved post stays open": { "testing.posts-and-runs": "1.4 1.8" },
  "an ended run still runs": { "testing.posts-and-runs": "2.6 2.8" },
  "every ended run has succeeded": { "testing.posts-and-runs": "2.6 2.8" },
  "a resolve or an end is only told once": { "testing.posts-and-runs": "1.8 2.8" },
  "a new ask is answered at once": {
    "testing.approve": "2.2 2.3",
    "testing.fail-after-answer": "2.4 3.1 3.2 3.3",
    "testing.order": "1.4 1.5 1.6 2.1 2.2 2.3 3.1 3.2 3.3 3.4 3.5",
    "testing.posts-and-runs": "3.6 3.7 3.8",
    "testing.second-ask": "2.3 2.4 2.5",
    "testing.unscripted": "2.1 2.2 3.1 3.2 4.1 4.2",
  },
  "a cancelled ask is only told once": { "testing.posts-and-runs": "3.4 3.5 3.8" },
  "the last line is used again": { "testing.order": "3.5", "testing.second-ask": "1.3 1.4 2.5" },
  "an ask without a line is approved": {
    "testing.order": "3.5",
    "testing.second-ask": "1.3 1.4 2.5",
    "testing.unscripted": "1.1 1.2 1.3 1.4 1.5 2.2 2.3 3.2 3.3 4.2 4.3",
  },
  "an ask without a line stays open": {
    "testing.order": "3.5",
    "testing.second-ask": "1.3 1.4 2.5",
    "testing.unscripted": "1.1 1.2 1.3 1.4 1.5 2.2 2.3 3.2 3.3 4.2 4.3",
  },
  "no answer is an approval": { "testing.no-answer": "1.2 1.3 2.3 2.4 2.5 2.6" },
  "no answer reads as expired": { "testing.no-answer": "1.2 2.3 2.4 2.5 2.6" },
  "an expired ask is answered": { "testing.expire": "1.2 1.3", "testing.order": "1.7" },
  "nobody has answered the ask": { "testing.approve": "1.2" },
  "an answer need not fit the ask": { "testing.wrong-script": "1.2 1.3 2.2 2.3 3.2 4.2 5.2" },
  "no question takes a text": { "testing.answer": "1.2 1.3 1.4 1.5 2.2 2.3" },
  "the fake shows only the lines that were sent": { "testing.details": "1.2" },
  "the fake does not know the details": { "testing.details": "1.2 1.3 1.4" },
  "a bad secret is taken": { "testing.signed-event": "2 3 5 6 7" },
  "every event has the same ID": { "testing.signed-event": "4" },
  "an event is signed for another time": { "testing.signed-event": "2 3 5" },
  "an event without its data": { "testing.signed-event": "2 3" },
  "a signature without its version": { "testing.signed-event": "1 2 3 5" },
  "an event is signed with another secret": { "testing.signed-event": "2 3 5" },
};

const kit = loadKit();
const run = (fault, more = {}) => runKit({ kit, only: "testing.", command: `"${process.execPath}" "${DRIVER}" "${fault}"`, ...more });

/** Where a text of the runner points: `#2 title: line 3 (asks.get): …` → `2.3`. */
function placeOf(text) {
  const [, step = "1"] = /^#(\d+) /.exec(text) ?? [];
  const [, line] = /(?:^|: )line (\d+) \(/.exec(text) ?? [];
  return line === undefined ? step : `${step}.${line}`;
}

/** The lines that fail with this fault, by case. */
async function failing(fault) {
  const { results, faults } = await run(fault);
  assert.deepEqual(faults, []);
  const failed = results.filter((r) => r.state !== "passed");
  return Object.fromEntries(failed.map((r) => [r.id, [...new Set(r.why.map(placeOf))].join(" ")]));
}

describe("the test helper", { concurrency: 4 }, () => {
  test("a helper that keeps the rules passes", async () => assert.deepEqual(await failing("none"), {}));

  for (const [fault, caught] of Object.entries(CAUGHT)) {
    test(`caught: ${fault}`, async () => assert.deepEqual(await failing(fault), caught));
  }

  test("caught: a request leaves the fake", async () => {
    const { results } = await run("a request leaves the fake");
    const caught = results.filter((r) => r.why.some((text) => /one request too many/.test(text)));
    // An event is signed without a fake.
    assert.deepEqual(caught.map((r) => r.id), results.map((r) => r.id).filter((id) => id !== "testing.signed-event"));
  });

  test("caught: a wait takes real time", async () => {
    const limits = { hello: 10_000, answer: 10_000, testing: 500 };
    const { results } = await run("a wait takes real time", { only: "testing.no-answer", limits });
    assert.match(results[0].why[0], /did not answer within 0\.5 s/);
  });
});

test("every line that expects something is reached by a fault", () => {
  const reached = new Set(Object.values(CAUGHT).flatMap((caught) => Object.entries(caught).flatMap(([id, places]) => places.split(" ").map((p) => `${id} ${p}`))));
  const cases = kit.cases.filter(({ data }) => data.id.startsWith("testing."));
  const all = cases.flatMap(({ data }) =>
    stepsOf(data).flatMap(({ call }, i) => {
      if (call.op !== "testing.fake") return [`${data.id} ${i + 1}`];
      return call.args.steps.flatMap((line, j) => (line.expect === undefined ? [] : [`${data.id} ${i + 1}.${j + 1}`]));
    }),
  );
  assert.equal(cases.length, 17);
  assert.deepEqual(all.filter((place) => !reached.has(place)), []);
});
