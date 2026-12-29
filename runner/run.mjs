#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Plays the cases against a driver and judges every answer: `node runner/run.mjs --driver "<command>"`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { sdkFindings } from "../checks/coverage.mjs";
import { isMain, KIT_ROOT, loadKit, stepsOf } from "../checks/lib/kit.mjs";
import { filled, lostRef } from "../checks/lib/refs.mjs";
import { spelled } from "../checks/lib/testing-names.mjs";
import { startMock } from "../mock/server.mjs";
import { DriverBroken, startDriver } from "./driver-process.mjs";
import { holdsKey, isDriverFault, judge, judgeFake } from "./judge.mjs";

const PROTOCOL = 1;
const SDKS = ["ts", "python", "php", "go", "rust"];
/** The first answer may take as long as a compiler needs. On the fake nothing waits, so a wait of minutes must be over at once. */
const LIMITS_MS = { hello: 300_000, answer: 10_000, testing: 2_000 };
const MAX_BREAKS = 3;
const TEST_KEY = "bpy_test_example_key_of_the_kit";
const NOW_MS = 1_796_271_790_000;
const KINDS = ["not_built", "behaves_differently"];

const USAGE = `node runner/run.mjs --driver "<command>" [--coverage <file> | --differences <file>] [--only <start of an id>]

  --driver       the command that starts the driver, run in the current folder
  --coverage     the SDK's coverage.json: cases of an op it leaves out are not played
  --differences  a list of cases the SDK is known not to pass; a listed case that passes is an error
  --only         play only the cases whose id starts like this`;

class UsageError extends Error {}

/** Cases and webhook vectors in one form: an id, the ops it needs, and its calls. */
export function itemsOf(kit) {
  const cases = kit.cases.map(({ data }) => ({ id: data.id, title: data.title, ops: data.ops, calls: stepsOf(data) }));
  const vectors = kit.vectors.vectors.map((vector) => ({
    id: vector.id,
    title: vector.title,
    ops: ["webhook.verify"],
    calls: stepsOf(vector).map((step) => {
      const { title, secret, tolerance_s, now, headers, payload, expect } = { ...vector, ...step };
      return { title, call: { op: "webhook.verify", args: { secret, tolerance_s, headers, payload } }, timeline: [], expect, nowMs: Math.round(now * 1000) };
    }),
  }));
  return [...cases, ...vectors];
}

/**
 * The arguments as the driver gets them: what an earlier call returned and, for the approvals, each fixture put in its
 * place; a test on the fake without what the case expects of it.
 */
function filledArgs({ op, args: written }, fixtures, results) {
  if (op === "testing.fake") return { steps: written.steps.map(({ expect, ...line }) => line) };
  const args = filled(written, results);
  if (op !== "approved" && op !== "approved_for") return args;
  const fill = (v) => (typeof v?.fixture === "string" ? { ...fixtures.get(v.fixture), ...v.merge } : v);
  const { ask, result } = args;
  return {
    ...args,
    ...(ask === undefined ? {} : { ask: fill(ask) }),
    ...(result === undefined ? {} : { result: { ...result, ask: fill(result.ask) } }),
  };
}

function helloFindings(kit, hello) {
  const known = kit.interface.ops.map((o) => o.op);
  const found = [];
  if (!SDKS.includes(hello.sdk)) found.push(`hello: sdk is ${JSON.stringify(hello.sdk)}, not one of ${SDKS.join(", ")}`);
  if (typeof hello.version !== "string" || !/^\d+\.\d+\.\d+/.test(hello.version)) found.push(`hello: ${JSON.stringify(hello.version)} is no version`);
  if (hello.protocol !== PROTOCOL) found.push(`hello: protocol is ${JSON.stringify(hello.protocol)}, this kit speaks ${PROTOCOL}`);
  if (!Array.isArray(hello.ops)) return [...found, "hello: has no list ops"];
  found.push(...hello.ops.filter((op) => !known.includes(op)).map((op) => `hello: ${JSON.stringify(op)} is no op of the kit`));
  if (new Set(hello.ops).size !== hello.ops.length) found.push("hello: an op is there twice");
  return found;
}

function listFindings(list, ids) {
  return Object.entries(list).flatMap(([id, row]) => [
    ...(ids.includes(id) ? [] : [`differences: there is no case ${id}`]),
    ...(KINDS.includes(row?.kind) ? [] : [`differences: ${id} needs a kind, ${KINDS.join(" or ")}`]),
    ...(typeof row?.what === "string" && row.what.trim() !== "" ? [] : [`differences: ${id} does not say what differs`]),
  ]);
}

/** Keeps one driver running, and starts a new one after a break so that one crash costs one case. */
function driverKeeper(command, env, limits) {
  let driver = null;
  let breaks = 0;
  const drop = (error) => {
    if (!(error instanceof DriverBroken)) throw error;
    driver = null;
    breaks += 1;
    return error;
  };
  return {
    get givenUp() {
      return breaks >= MAX_BREAKS;
    },
    /** Starts the driver when there is none, and returns what it says about itself. */
    async hello() {
      driver = startDriver(command, env);
      try {
        return await driver.ask({ cmd: "hello" }, limits.hello);
      } catch (error) {
        throw drop(error);
      }
    },
    async call(message, limitMs) {
      if (driver === null) await this.hello();
      try {
        return await driver.ask(message, limitMs);
      } catch (error) {
        throw drop(error);
      }
    },
    async close() {
      return driver === null ? null : driver.close(limits.answer);
    },
  };
}

/**
 * Plays every call of an item. `faults` are what an SDK may be known for; `hard` ones never are: a broken driver, a
 * fault of the driver itself, or the API key in an answer.
 */
async function play(item, { keeper, mock, fixtures, userAgent, limits, spell }) {
  const results = [];
  const faults = [];
  const hard = [];
  for (const [i, step] of item.calls.entries()) {
    const several = item.calls.length > 1;
    const id = several ? `${item.id}#${i + 1}` : item.id;
    const say = (list, texts) => list.push(...texts.map((t) => (several ? `#${i + 1} ${step.title}: ${t}` : t)));
    const { api_key: apiKey = TEST_KEY, base_url: baseUrl = "{mock}", ...options } = step.client ?? {};
    const nowMs = step.now === "real" ? Date.now() : (step.nowMs ?? NOW_MS);
    const { op, args } = step.call;
    const lost = op === "testing.fake" ? undefined : lostRef(args, results);
    if (lost !== undefined) {
      say(faults, [`not played: it needs what step ${lost.result_of} returns`]);
      results.push(undefined);
      continue;
    }
    mock.play({ timeline: step.timeline ?? [], apiKey: apiKey.trim(), userAgent, nowMs });
    try {
      const answer = await keeper.call({
        cmd: "call",
        id,
        base_url: baseUrl.replace("{mock}", mock.url),
        kit_url: mock.url,
        client: { api_key: apiKey, ...options },
        now_ms: nowMs,
        op,
        args: filledArgs(step.call, fixtures, results),
      }, op.startsWith("testing.") ? (limits.testing ?? limits.answer) : limits.answer);
      results.push(answer.result);
      if (answer.id !== id) say(hard, [`the driver answered for ${JSON.stringify(answer.id)}`]);
      const lines = op === "testing.fake" ? args.steps : undefined;
      const isHard = isDriverFault(answer, lines) || holdsKey(answer, apiKey);
      const about = { answer, apiKey, fixtures };
      const wrong = lines === undefined ? judge({ ...about, expect: filled(step.expect, results) }) : judgeFake({ ...about, lines, spell });
      say(isHard ? hard : faults, wrong);
    } catch (error) {
      if (!(error instanceof DriverBroken)) throw error;
      say(hard, [error.message]);
    } finally {
      say(faults, mock.end());
    }
    if (hard.length > 0) break;
  }
  return { faults, hard };
}

/** What a played item comes to, given what is listed about it. */
function verdict({ faults, hard }, listed) {
  const all = [...hard, ...faults];
  if (listed === undefined) return all.length === 0 ? { state: "passed", why: [] } : { state: "failed", why: all };
  if (listed.kind === "not_built") return { state: "failed", why: ["listed as not_built, but the driver has every op it needs", ...all] };
  if (all.length === 0) return { state: "failed", why: ["listed as a difference, but it passes: take it off the list"] };
  return hard.length > 0 ? { state: "failed", why: all } : { state: "listed", why: [listed.what, ...faults] };
}

/** The same for an item that needs an op the driver does not have. */
function verdictWithout(missing, listed, { coverage, differences }) {
  const lacks = `the driver has no ${missing.join(", ")}`;
  if (coverage !== undefined) return { state: "left out", why: [lacks] };
  if (listed?.kind === "not_built") return { state: "listed", why: [listed.what] };
  return { state: "failed", why: [differences === undefined ? lacks : `${lacks}, and the list does not say not_built`] };
}

/**
 * Runs the kit against a driver. Returns one result per case or vector (`state` is passed, failed, listed or left out)
 * and `faults`, what was wrong with the run as a whole.
 */
export async function runKit({ kit, command, coverage, differences, only = "", onResult = () => {}, limits = LIMITS_MS }) {
  const started = performance.now();
  const all = itemsOf(kit);
  const items = all.filter((item) => item.id.startsWith(only));
  if (items.length === 0) throw new UsageError(`no case starts with ${only}`);
  const fixtures = new Map(kit.fixtures.map((f) => [f.name, f.data]));
  const mock = await startMock({ fixtures });
  const keeper = driverKeeper(command, {
    BEEPY_KIT_DIR: resolve(kit.root),
    // The machine's own key never reaches a driver. An SDK that reads the environment by itself gets these and fails.
    BEEPY_API_KEY: "bpy_test_example_from_the_environment",
    BEEPY_API_URL: `${mock.url}/from-the-environment`,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  }, limits);
  const results = [];
  const faults = [];
  let hello = null;
  try {
    hello = await keeper.hello();
    faults.push(...helloFindings(kit, hello));
    if (faults.length === 0 && coverage !== undefined) faults.push(...sdkFindings(kit, coverage, hello.ops).map((f) => `coverage: ${f}`));
    if (differences !== undefined) faults.push(...listFindings(differences, all.map((i) => i.id)));
    if (faults.length === 0) {
      const context = {
        keeper,
        mock,
        fixtures,
        limits,
        userAgent: `beepy-sdk-${hello.sdk}/${hello.version}`,
        spell: (name) => spelled(kit.interface, hello.sdk, name),
      };
      for (const item of items) {
        const listed = differences !== undefined && Object.hasOwn(differences, item.id) ? differences[item.id] : undefined;
        const missing = item.ops.filter((op) => !hello.ops.includes(op));
        const from = performance.now();
        let result;
        if (missing.length > 0) result = verdictWithout(missing, listed, { coverage, differences });
        else if (keeper.givenUp) result = { state: "failed", why: [`not played: the driver broke ${MAX_BREAKS} times`] };
        else result = verdict(await play(item, context), listed);
        results.push({ id: item.id, title: item.title, ms: performance.now() - from, ...result });
        onResult(results.at(-1));
      }
    }
  } catch (error) {
    if (!(error instanceof DriverBroken)) throw error;
    faults.push(error.message);
  } finally {
    const wrongEnd = await keeper.close();
    if (wrongEnd !== null) faults.push(wrongEnd);
    faults.push(...mock.end());
    await mock.close();
  }
  const ok = faults.length === 0 && results.every((r) => r.state !== "failed");
  return { ok, hello, results, faults, seconds: (performance.now() - started) / 1000 };
}

const LABELS = { passed: "ok      ", failed: "FAIL    ", listed: "listed  ", "left out": "left out" };

function printResult({ id, state, why }) {
  console.log(`${LABELS[state]} ${id}`);
  for (const text of why) console.log(`           ${text}`);
}

function printSummary({ hello, results, faults, seconds }, kit, only) {
  for (const text of faults) console.log(`FAIL     ${text}`);
  const count = (state) => results.filter((r) => r.state === state).length;
  const counts = Object.keys(LABELS).filter((s) => s === "passed" || count(s) > 0).map((s) => `${count(s)} ${s}`);
  const who = hello === null ? "no driver" : `${hello.sdk} ${hello.version}`;
  const part = only === undefined ? "" : `, only ${only}`;
  console.log(`\nkit ${kit.version}, ${who}${part}: ${counts.join(", ")} in ${seconds.toFixed(1)} s`);
}

async function main() {
  let options;
  try {
    const text = { type: "string" };
    options = parseArgs({ options: { driver: text, coverage: text, differences: text, only: text } }).values;
  } catch (error) {
    throw new UsageError(error.message);
  }
  if (options.driver === undefined) throw new UsageError("--driver is missing");
  if (options.coverage !== undefined && options.differences !== undefined) throw new UsageError("give --coverage or --differences, not both");
  const json = (path) => {
    if (path === undefined) return undefined;
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new UsageError(`${path}: ${error.message}`);
    }
  };
  const kit = loadKit(KIT_ROOT);
  const run = await runKit({
    kit,
    command: options.driver,
    coverage: json(options.coverage),
    differences: json(options.differences),
    only: options.only,
    onResult: printResult,
  });
  printSummary(run, kit, options.only);
  return run.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  }
}
