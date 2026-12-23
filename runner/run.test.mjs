// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs the kit against a driver with one fault at a time, and checks the comparison of results.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadKit } from "../checks/lib/kit.mjs";
import { spelled } from "../checks/lib/testing-names.mjs";
import { startDriver } from "./driver-process.mjs";
import { differences, holdsKey, isDriverFault, judge, judgeFake } from "./judge.mjs";
import { itemsOf, runKit } from "./run.mjs";

const kit = loadKit();
const DRIVER = fileURLToPath(new URL("fake-driver.mjs", import.meta.url));
const CASE = "posts.create.basic";
const command = (fault) => `"${process.execPath}" "${DRIVER}" "${fault}"`;
const run = (fault, more = {}) =>
  runKit({ kit, command: command(fault), only: CASE, limits: { hello: 10_000, answer: 1_000 }, ...more });
const coverageWith = (change = () => {}) => {
  const ops = Object.fromEntries(kit.interface.ops.map((o) => [o.op, { status: "left_out", reason: "Not yet." }]));
  ops["posts.create"] = { status: "built" };
  change(ops);
  return { ops };
};

test("a good driver passes", async () => {
  const { ok, results, faults } = await run("none");
  assert.deepEqual([ok, results.map((r) => [r.id, r.state]), faults], [true, [[CASE, "passed"]], []]);
});

for (const [fault, says] of [
  ["sends more", /the body is .*"tone":"neutral"/],
  ["drops a field", /result\.priority is null, not "normal"/],
  ["tells the key", /the API key is in the answer/],
  ["wrong id", /the driver answered for "another"/],
  ["no lists", /has no list retries/],
  ["own fault", /the driver could not do its work: no idea/],
  ["ends", /the driver ended \(exit code 3\)/],
  ["never answers", /did not answer within 1 s/],
  ["writes text", /a line that is no JSON object: creating the post/],
]) {
  test(`a driver that ${fault === "own fault" ? "has a fault of its own" : fault} fails the case`, async () => {
    const { ok, results } = await run(fault);
    assert.equal(ok, false);
    assert.equal(results[0].state, "failed");
    assert.ok(results[0].why.some((text) => says.test(text)), results[0].why.join("\n"));
  });
}

for (const [fault, says] of [
  ["answers twice", /a line nobody asked for/],
  ["ends badly", /the driver ended \(exit code 4\)/],
  ["old protocol", /protocol is 0, this kit speaks 1/],
  ["unknown op", /"posts\.make" is no op of the kit/],
  ["unknown sdk", /sdk is "cobol"/],
]) {
  test(`a driver with the fault "${fault}" fails the run`, async () => {
    const { ok, faults } = await run(fault);
    assert.equal(ok, false);
    assert.ok(faults.some((text) => says.test(text)), faults.join("\n"));
  });
}

test("a driver that does not start fails the run", async () => {
  const { ok, faults } = await runKit({ kit, command: "exit 7", only: CASE });
  assert.deepEqual([ok, faults], [false, ["the driver ended (exit code 7)"]]);
});

// On Windows the shell keeps the input open, so a write to it never fails.
const onWindows = process.platform === "win32" ? "the shell keeps the input open" : false;
test("a driver that closes its input and ends is reported with its end, one that lives on with the closed input", { skip: onWindows }, async () => {
  const askAfterClose = async (command) => {
    const driver = startDriver(command, {});
    await sleep(200); // the input is closed by now, so the write fails
    return driver.ask({ op: "hello" }, 5_000).then(() => null, (error) => error.message);
  };
  assert.equal(await askAfterClose("exec 0<&-; sleep 0.4; exit 7"), "the driver ended (exit code 7)");
  assert.equal(await askAfterClose("exec 0<&-; sleep 30"), "the driver closed its standard input");
});

test("a driver that breaks is started again, three times", async () => {
  const { results } = await run("ends", { only: "posts.create", differences: undefined });
  assert.equal(results.length, 4);
  assert.match(results[3].why[0], /not played: the driver broke 3 times/);
  const four = await run("ends", { only: "", coverage: coverageWith() });
  const failed = four.results.filter((r) => r.state === "failed").map((r) => r.why[0]);
  assert.equal(failed.filter((why) => /the driver ended/.test(why)).length, 3);
  assert.ok(failed.slice(3).every((why) => /not played: the driver broke 3 times/.test(why)));
});

test("an op the driver lacks: failed, left out, or listed", async () => {
  const only = "posts.get";
  assert.match((await run("none", { only })).results[0].why[0], /the driver has no posts\.get/);
  const left = await run("none", { only, coverage: coverageWith() });
  assert.deepEqual([left.ok, left.results[0].state], [true, "left out"]);
  const listed = await run("none", { only, differences: { [only]: { kind: "not_built", what: "Not there." } } });
  assert.deepEqual([listed.ok, listed.results[0].state], [true, "listed"]);
  const wrongKind = await run("none", { only, differences: { [only]: { kind: "behaves_differently", what: "x" } } });
  assert.equal(wrongKind.ok, false);
});

test("a listed case that passes is an error, one that fails is listed", async () => {
  const differs = { [CASE]: { kind: "behaves_differently", what: "Sends a tone." } };
  assert.match((await run("none", { differences: differs })).results[0].why[0], /it passes: take it off the list/);
  const known = await run("sends more", { differences: differs });
  assert.deepEqual([known.ok, known.results[0].state, known.results[0].why[0]], [true, "listed", "Sends a tone."]);
  const built = await run("none", { differences: { [CASE]: { kind: "not_built", what: "x" } } });
  assert.match(built.results[0].why[0], /the driver has every op/);
});

test("being listed hides neither a broken driver nor the key", async () => {
  const listed = { [CASE]: { kind: "behaves_differently", what: "x" } };
  for (const fault of ["ends", "own fault", "tells the key"]) {
    assert.equal((await run(fault, { differences: listed })).results[0].state, "failed", fault);
  }
});

test("a list that does not fit the kit fails the run", async () => {
  const { faults } = await run("none", { differences: { "posts.none": { kind: "other", what: " " } } });
  assert.equal(faults.length, 3);
});

test("a coverage file that does not fit fails the run", async () => {
  const file = coverageWith((ops) => {
    delete ops["posts.get"];
    ops["posts.list"] = { status: "left_out", reason: "" };
    ops["posts.create"] = { status: "left_out", reason: "x" };
    ops["asks.get"] = { status: "built" };
    ops["asks.make"] = { status: "maybe" };
  });
  const { ok, faults } = await run("none", { coverage: file });
  assert.equal(ok, false);
  for (const says of [
    /posts\.get is not in the file/,
    /posts\.list is left out without a reason/,
    /the driver has posts\.create, which the file does not call built/,
    /asks\.get is built, but the driver does not have it/,
    /asks\.make is no op of the kit/,
    /asks\.make is neither built nor left_out/,
  ]) {
    assert.ok(faults.some((text) => says.test(text)), `${says} in:\n${faults.join("\n")}`);
  }
});

test("the driver never gets the key of the machine", () => {
  const args = ["runner/run.mjs", "--driver", command("reads the environment"), "--only", CASE];
  const done = spawnSync(process.execPath, args, {
    cwd: kit.root,
    env: { ...process.env, BEEPY_API_KEY: "bpy_test_example_of_the_machine" },
    encoding: "utf8",
  });
  assert.equal(done.status, 0, done.stdout);
  assert.equal(done.stderr.trim(), "bpy_test_example_from_the_environment");
});

test("the command line: exit code 1 for a failed case, 2 for a wrong call", () => {
  const start = (...args) => spawnSync(process.execPath, ["runner/run.mjs", ...args], { cwd: kit.root, encoding: "utf8" });
  const failed = start("--driver", command("sends more"), "--only", CASE);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /FAIL {5}posts\.create\.basic\n {11}/);
  for (const args of [[], ["--driver", "x", "--only", "nothing"], ["--driver", "x", "--coverage", "none.json"], ["--drive", "x"]]) {
    const wrong = start(...args);
    assert.equal(wrong.status, 2, args.join(" "));
    assert.match(wrong.stderr, /--driver "<command>"/);
  }
});

test("a webhook vector is one call per step, and a step names only what differs", () => {
  const vector = { ...kit.vectors.vectors[0], steps: [{ title: "a", expect: { ok: true } }, { title: "b", now: 5, expect: { ok: false } }] };
  const [item] = itemsOf({ ...kit, cases: [], vectors: { vectors: [vector] } });
  assert.deepEqual(item.calls.map((c) => [c.title, c.nowMs, c.expect.ok]), [["a", vector.now * 1000, true], ["b", 5000, false]]);
  assert.deepEqual(item.calls[1].call.args.headers, vector.headers);
});

const FIXTURES = new Map([["post.one", { id: "p", text: null, tags: [], sender: { name: "CI" } }]]);
const compare = (got, want) => differences(got, want, FIXTURES);

test("rule 7: a missing key and null are equal, numbers are compared by value", () => {
  assert.deepEqual(compare({ id: "p", tags: [], sender: { name: "CI", id: null } }, { fixture: "post.one" }), []);
  assert.deepEqual(compare({ n: 1.0 }, { n: 1 }), []);
  assert.deepEqual(compare(null, null), []);
});

test("rule 7: a fixture means every field, an object the fields it lists", () => {
  const more = { id: "p", tags: [], sender: { name: "CI", kind: "x" }, note: "n" };
  assert.deepEqual(compare(more, { fixture: "post.one" }), ['result.sender.kind is "x", not null', 'result.note is "n", not null']);
  assert.deepEqual(compare(more, { sender: { name: "CI" } }), []);
  assert.deepEqual(compare({ ask: more }, { ask: { fixture: "post.one", merge: { note: "n", sender: { name: "CI", kind: "x" } } } }), []);
});

test("rule 7: what is not equal", () => {
  for (const [got, want] of [
    [{ tags: null }, { tags: [] }],
    [{ text: "" }, { text: null }],
    [{ n: "1" }, { n: 1 }],
    [{ on: false }, { on: null }],
    [{ list: ["a", "b"] }, { list: ["a", "c"] }],
    [{ list: ["a", "b"] }, { list: ["a"] }],
    ["text", { id: "p" }],
    [{}, null],
  ]) {
    assert.equal(compare(got, want).length, 1, JSON.stringify([got, want]));
  }
});

const judged = (answer, expect) => judge({ answer: { extra_keys: [], retries: [], ...answer }, expect, apiKey: "bpy_test_example", fixtures: FIXTURES });
const api = (more = {}) => ({ ok: false, error: { type: "api", message: "rate_limited", status: 429, code: "rate_limited", problem: null, ...more } });
const WANT_API = { ok: false, error: { type: "api", status: 429, code: "rate_limited" } };

test("errors, retries and extra keys are compared", () => {
  assert.deepEqual(judged(api(), WANT_API), []);
  assert.match(judged(api({ status: 500 }), WANT_API)[0], /error\.status is 500, not 429/);
  assert.match(judged(api({ message: "Too many" }), WANT_API)[0], /the message is "Too many", not the code/);
  assert.match(judged(api({ type: "network" }), WANT_API)[0], /not of type api/);
  assert.match(judged({ ok: true, result: 1 }, WANT_API)[0], /returned 1 instead of failing/);
  assert.match(judged(api(), { ok: true, result: null })[0], /the call failed: api error/);
  assert.match(judged({ ok: true, extra_keys: ["new"] }, { ok: true, result: null })[0], /extra_keys is \["new"\], not \[\]/);
  assert.match(judged({ ok: true, replayed: true }, { ok: true, result: null, replayed: false })[0], /replayed is true, not false/);
  const retries = [{ code: "http_429", wait_s: { min: 1, max: 1.25 }, next_try: 2 }];
  const heard = (wait_s) => ({ ok: true, retries: [{ type: "api", code: "http_429", wait_s, next_try: 2 }] });
  assert.deepEqual(judged(heard(1.2), { ok: true, result: null, retries }), []);
  assert.match(judged(heard(2), { ok: true, result: null, retries })[0], /wait_s is 2, not 1 to 1\.25 s/);
  assert.match(judged(heard(1), { ok: true, result: null })[0], /on_retry was called 1 times, not 0/);
});

test("the key is found anywhere in an answer, also a piece of a bad one", () => {
  assert.ok(holdsKey({ error: { message: "bad key bpy_test_a\nb" } }, "bpy_test_a\nb"));
  assert.ok(holdsKey({ error: { message: "stopped after bpy_test_a" } }, "bpy_test_a b"));
  assert.ok(holdsKey({ result: { "bpy_test_a": 1 } }, " bpy_test_a "));
  assert.ok(!holdsKey({ result: "a post" }, ""));
});

test("a pattern, and a value that must be another one", () => {
  assert.deepEqual(compare({ id: "p1", n: 1 }, { id: { match: "^p\\d$" } }), []);
  assert.match(compare({ id: "q" }, { id: { match: "^p" } })[0], /result\.id is "q", which does not match \^p/);
  assert.match(compare({ id: 5 }, { id: { match: "5" } })[0], /does not match/);
  assert.deepEqual(compare({ id: "p2" }, { id: { not: "p1" } }), []);
  for (const id of ["p1", null]) assert.match(compare({ id }, { id: { not: "p1" } })[0], /must be another value/);
});

const played = (lines, result, sdk = "python") =>
  judgeFake({ answer: { ok: true, result }, lines, apiKey: "bpy_test_example", fixtures: FIXTURES, spell: (name) => spelled(kit.interface, sdk, name) });
const MISTAKE = { ok: false, error: { type: "mistake", names: ["answer"], says: ["Ship?"] } };
const mistake = (message) => [{ ok: false, error: { type: "mistake", message } }];

test("a mistake names the fix as the language writes it, and is no error of the SDK", () => {
  const line = [{ op: "asks.get", args: {}, expect: MISTAKE }];
  assert.deepEqual(played(line, mistake('Use answer(...) for "Ship?".')), []);
  assert.deepEqual(played(line, mistake('Use Answer(...) for "Ship?".'), "go"), []);
  assert.match(played(line, mistake('Use no_answer() for "Ship?".'))[0], /line 1 \(asks\.get\): the mistake does not name answer/);
  assert.match(played(line, mistake("Use answer(...)."))[0], /does not name "Ship\?"/);
  assert.match(played(line, mistake(""))[0], /has no message/);
  assert.match(played(line, [{ ok: false, error: { type: "network", message: "x" } }])[0], /not of type mistake/);
  assert.match(played(line, [{ ok: true, result: {} }])[0], /returned \{\} instead of failing/);
  assert.match(judged({ ok: false, error: { type: "mistake", message: "x" } }, WANT_API)[0], /unknown error type "mistake"/);
});

test("a line on the fake without expect must succeed; what was sent is compared in every field", () => {
  assert.match(played([{ script: "approve" }], mistake("x"))[0], /line 1 \(approve\): the call failed: mistake error "x"/);
  const sent = [{ read: "sent", expect: { ok: true, result: [{ path: "/v1/posts" }] } }];
  assert.deepEqual(played(sent, [{ ok: true, result: [{ path: "/v1/posts", json: null }] }]), []);
  assert.match(played(sent, [{ ok: true, result: [{ path: "/v1/posts", json: {} }] }])[0], /result\[0\]\.json is \{\}, not null/);
  const call = [{ op: "posts.create", args: {} }];
  assert.match(played(call, [{ ok: true, result: {}, extra_keys: ["mood"] }])[0], /extra_keys is \["mood"\]/);
  assert.match(played(call, [])[0], /answered 0 lines, not 1/);
  assert.match(played(call, null)[0], /has no list result/);
  assert.match(played(call, [null])[0], /its answer has no ok/);
});

test("a line that needs what a failed one returns is no fault of the driver", () => {
  const lines = [{ op: "asks.create", args: {} }, { op: "asks.get", args: { ask_id: { result_of: 1, field: "id" } } }];
  const result = [{ ok: false, error: { type: "network", message: "x" } }, { ok: false, error: { type: "driver", message: "no ID" } }];
  assert.equal(isDriverFault({ ok: true, result }, lines), false);
  assert.match(played(lines, result)[1], /line 2 \(asks\.get\): not played: it needs what line 1 returns/);
  assert.equal(isDriverFault({ ok: true, result: [result[1], result[1]] }, lines), true);
});

test("a driver gets the whole ask where a case of approved names a fixture", async () => {
  const { results } = await runKit({ kit, command: command("shows args"), only: "approved.table", limits: { hello: 10_000, answer: 1_000 } });
  const shown = results[0].why.join("\n");
  assert.match(shown, /"answer":\{"answers":\{"confirm":\{"options":\["approve"\]/);
  assert.match(shown, /"question":"ship"/);
  assert.doesNotMatch(shown, /fixture|merge/);
});
