#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks that the kit's own files are well formed and agree with each other: `node checks/lint.mjs`.
// Whether they are complete is the job of coverage.mjs.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { localRefs, validate } from "./lib/json-schema.mjs";
import { fixtureNames, isMain, KIT_ROOT, loadKit, pathIn, stepsOf } from "./lib/kit.mjs";
import { nameFindings } from "./lib/names.mjs";
import { isRef, refFindings } from "./lib/refs.mjs";
import { spelled } from "./lib/testing-names.mjs";

const VERSION = /^\d+\.\d+\.\d+$/;
/** The one case in which time really passes. */
const TIMEOUT_CASE = "retry.timeout";
const PROTOCOL_ARGS = {
  request: ["method", "path", "query", "json", "idempotency_key"],
  approved: ["ask", "result", "question", "option"],
  approved_for: ["ask", "result", "runs", "where", "question", "option"],
  "testing.signed_event": ["secret", "type", "data"],
};
const FAKE = "testing.fake";
/** The arguments of the script lines that have some. */
const SCRIPT_ARGS = { answer: ["answers"], fail: ["status", "code"] };

const isNewer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] > y[i];
};

/** What the kit is called after a case is added: a minor release. Until then `VERSION` is still the last one. */
const nextRelease = (version) => version.replace(/^(\d+)\.(\d+)\..*$/, (_, major, minor) => `${major}.${Number(minor) + 1}.0`);

/** `PostWriteResult` → `post-write-result`, the first part of a fixture's name. */
const kebab = (name) => name.replace(/(?<=[a-z0-9])(?=[A-Z])/g, "-").toLowerCase();

const pathPattern = (template) =>
  new RegExp(`^${template.split(/\{\w+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+")}$`);

function sourceFindings(kit) {
  const found = [];
  if (!VERSION.test(kit.version)) found.push(`VERSION: "${kit.version}" is not a version`);
  if (kit.source.sha256 !== kit.contractSha256) found.push("contract/SOURCE.json: sha256 is not the contract file's");
  if (kit.source.contract_version !== kit.contract.version) found.push("contract/SOURCE.json: contract_version is not the contract's");
  return found;
}

function argumentFindings(kit, call) {
  const op = kit.interface.ops.find((o) => o.op === call.op);
  if (op === undefined) return [`calls "${call.op}", which is not in interface.json`];
  if (call.op === FAKE) return fakeFindings(kit, call);
  // An event that was signed a moment ago cannot stand in a file of vectors.
  if (call.op === "webhook.verify") return isRef(call.args.payload) ? [] : ["webhook checks belong in webhook/vectors.json"];
  const given = Object.keys(call.args);
  if (PROTOCOL_ARGS[op.op] !== undefined) {
    const found = given.filter((k) => !PROTOCOL_ARGS[op.op].includes(k)).map((k) => `${op.op} has no argument "${k}"`);
    if (op.op === "approved" || op.op === "approved_for") {
      if (given.includes("ask") === given.includes("result")) found.push(`${op.op} needs either ask or result`);
      if (given.includes("question") !== given.includes("option")) found.push(`${op.op} needs question and option, or neither`);
      if (op.op === "approved_for" && !given.includes("runs")) found.push("approved_for needs \"runs\"");
    } else {
      const needed = op.op === "request" ? ["method", "path"] : PROTOCOL_ARGS[op.op];
      for (const k of needed) if (!given.includes(k)) found.push(`${op.op} needs "${k}"`);
    }
    return found;
  }
  const options = op.options.map((o) => (o === "timeout" ? "timeout_s" : o));
  const allowed = [...op.arguments.map((a) => a.name), ...options];
  const found = given.filter((k) => !allowed.includes(k)).map((k) => `${op.op} has no argument "${k}"`);
  for (const argument of op.arguments) {
    const value = call.args[argument.name];
    if (argument.in === "path") {
      if (value === undefined) found.push(`${op.op} needs "${argument.name}"`);
      continue;
    }
    if (value === undefined) {
      if (argument.required.length > 0) found.push(`${op.op} needs "${argument.name}"`);
      continue;
    }
    const fields = [...argument.required, ...argument.optional];
    for (const k of Object.keys(value)) if (!fields.includes(k)) found.push(`${op.op} does not offer the field "${k}"`);
    for (const k of argument.required) if (value[k] === undefined) found.push(`${op.op} needs the field "${k}"`);
  }
  return found;
}

/** The lines of a test on the fake: script lines with their arguments, calls the client has, names that exist. */
function fakeFindings(kit, { args }) {
  return args.steps.flatMap((line, i) => {
    const found = refFindings(line, i + 1);
    if (line.script !== undefined) {
      const want = SCRIPT_ARGS[line.script] ?? [];
      const given = Object.keys(line.args ?? {});
      if (want.length !== given.length || !want.every((k) => given.includes(k))) found.push(`${line.script} takes ${want.join(", ") || "nothing"}`);
    }
    if (line.op?.startsWith("testing.") || line.op === "webhook.verify") found.push(`the client has no ${line.op}`);
    else if (line.op !== undefined) found.push(...argumentFindings(kit, line));
    for (const name of line.expect?.error?.names ?? []) {
      if (spelled(kit.interface, "python", name) === undefined) found.push(`"${name}" is no name of the helper or a client option`);
    }
    return found.map((why) => `line ${i + 1}: ${why}`);
  });
}

/** The ops a step calls, those on a fake included. */
const calledBy = ({ call }) => [call.op, ...(call.op === FAKE ? call.args.steps.flatMap((line) => line.op ?? []) : [])];

function timelineFindings(kit, step, id) {
  const op = kit.interface.ops.find((o) => o.op === step.call.op);
  const found = [];
  const remembered = new Set();
  for (const [i, entry] of (step.timeline ?? []).entries()) {
    const at = `timeline ${i + 1}`;
    if (entry.request === undefined) {
      const s = entry.sleep_s;
      if (typeof s === "object" && s.min > s.max) found.push(`${at}: min is above max`);
      if (step.timeline[i + 1]?.sleep_s !== undefined) found.push(`${at}: two sleeps in a row, write their sum`);
      continue;
    }
    if (entry.respond.delay_ms !== undefined && id !== TIMEOUT_CASE) found.push(`${at}: only ${TIMEOUT_CASE} may take real time`);
    const { method, path, raw_path: raw, headers = {} } = entry.request;
    if (Array.isArray(op?.operations)) {
      const fits = op.operations.some((o) => o.method === method && pathPattern(o.path).test(path));
      if (!fits) found.push(`${at}: ${op.op} never sends ${method} ${path}`);
    }
    if (raw !== undefined && decodeURIComponent(raw) !== path) found.push(`${at}: raw_path is not path, encoded`);
    for (const [name, rule] of Object.entries(headers)) {
      if (typeof rule === "string") continue;
      if (rule.same !== undefined && !remembered.has(rule.same)) found.push(`${at}: "${rule.same}" was not captured before`);
      if (rule.capture !== undefined) remembered.add(rule.capture);
      if (rule.match !== undefined) {
        try {
          new RegExp(rule.match, "u");
        } catch {
          found.push(`${at}: the pattern for ${name} is not valid`);
        }
      }
    }
  }
  return found;
}

function caseFindings(kit) {
  const found = [];
  const resolve = localRefs(kit.schema);
  const known = new Set(kit.interface.ops.map((o) => o.op));
  const seen = new Map();

  const checkItem = (item, path) => {
    if (seen.has(item.id)) found.push(`${path}: the id ${item.id} is also in ${seen.get(item.id)}`);
    seen.set(item.id, path);
    if (isNewer(item.since, nextRelease(kit.version))) found.push(`${path}: since ${item.since} is newer than the kit, ${kit.version}, and its next release`);
  };

  for (const { path, data } of kit.cases) {
    const wrong = validate(kit.schema, data, resolve);
    found.push(...wrong.map((w) => `${path}: ${w}`));
    if (wrong.length > 0) continue;
    checkItem(data, path);
    const want = `cases/${data.id.split(".")[0]}/${data.id}.json`;
    if (path !== want) found.push(`${path}: the id asks for ${want}`);
    for (const op of data.ops) if (!known.has(op)) found.push(`${path}: "${op}" is not in interface.json`);
    const called = new Set(stepsOf(data).flatMap(calledBy));
    if (called.size !== data.ops.length || !data.ops.every((o) => called.has(o))) found.push(`${path}: ops is not the list of the ops it calls`);
    for (const [i, step] of stepsOf(data).entries()) {
      const where = step.title === data.title ? path : `${path} (${step.title})`;
      // The references inside a test on the fake are about its own lines.
      const refs = step.call.op === FAKE ? [] : refFindings(step, i + 1);
      found.push(...[...argumentFindings(kit, step.call), ...refs, ...timelineFindings(kit, step, data.id)].map((w) => `${where}: ${w}`));
    }
  }

  const path = "webhook/vectors.json";
  const wrong = validate(kit.schema.$defs.vectors_file, kit.vectors, resolve);
  found.push(...wrong.map((w) => `${path}: ${w}`));
  if (wrong.length === 0) {
    for (const vector of kit.vectors.vectors) {
      checkItem(vector, path);
      if (!vector.id.startsWith("webhook.")) found.push(`${path}: the id ${vector.id} does not start with "webhook."`);
    }
  }
  return found;
}

function fixtureFindings(kit) {
  const found = [];
  const schemas = new Map(Object.keys(kit.contract.schemas).map((name) => [kebab(name), name]));
  const used = new Set(fixtureNames([kit.cases.map((c) => c.data), kit.vectors]));
  const present = new Set(kit.fixtures.map((f) => f.name));
  for (const name of used) if (!present.has(name)) found.push(`fixtures/${name}.json is used by a case and does not exist`);
  for (const { name, path, data } of kit.fixtures) {
    if (!used.has(name)) found.push(`${path}: no case uses it`);
    const schema = schemas.get(name.split(".")[0]);
    if (schema === undefined) {
      found.push(`${path}: the first part of the name is no schema of the contract`);
      continue;
    }
    found.push(...validate(kit.contract.schemas[schema], data, kit.contract.resolveRef).map((w) => `${path}: ${w}`));
  }
  return found;
}

/**
 * An optional `""` or `false` in a type whose Go form is plain: a Go SDK cannot tell it from a missing field, so a case
 * that holds one would fail an SDK that is right. The same for the details of a new ask.
 */
function plainFindings(kit) {
  const optional = (name) => kit.models.returned.find((t) => t.name === name)?.fields.filter((f) => f.optional).map((f) => f.name) ?? [];
  const [question, option] = ["AskQuestion", "AskOption"].map(optional);
  const zeros = (value, names, place) =>
    names.filter((n) => value?.[n] === "" || value?.[n] === false).map((n) => `${place}.${n} is ${JSON.stringify(value[n])}, which Go reads like a missing field: leave it out`);
  const list = (value) => (Array.isArray(value) ? value : []);
  const walk = (value) => {
    if (value === null || typeof value !== "object") return [];
    const sent = value.body?.details ?? {};
    const own = [...zeros(sent, Object.keys(sent), "details"), ...list(value.questions).flatMap((q) => [...zeros(q, question, "questions"), ...list(q?.options).flatMap((o) => zeros(o, option, "options"))])];
    return [...own, ...Object.values(value).flatMap(walk)];
  };
  return [...kit.fixtures, ...kit.cases].flatMap(({ path, data }) => walk(data).map((w) => `${path}: ${w}`));
}

function licenceFindings(root) {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && (/\.(mjs|js|ts|sh)$/.test(e.name) || e.parentPath.endsWith("scripts")))
    .map((e) => pathIn(root, join(e.parentPath, e.name)))
    .filter((path) => !/(^|\/)(node_modules|\.[^/]+)\//.test(path))
    .filter((path) => !readFileSync(join(root, path), "utf8").split("\n", 2).join("\n").includes("SPDX-License-Identifier: MIT"))
    .map((path) => `${path}: has no SPDX line at the top`);
}

/** Everything wrong in the kit's files, one text each. */
export function lint(kit) {
  return [...sourceFindings(kit), ...nameFindings(kit), ...caseFindings(kit), ...fixtureFindings(kit), ...plainFindings(kit), ...licenceFindings(kit.root)];
}

if (isMain(import.meta.url)) {
  const kit = loadKit(process.argv[2] ?? KIT_ROOT);
  const found = lint(kit);
  for (const text of found) console.error(text);
  console.log(
    `lint: ${kit.interface.ops.length} ops, ${kit.leftOut.length} left out, ${kit.cases.length} cases, ` +
      `${kit.vectors.vectors.length} webhook vectors, ${kit.fixtures.length} fixtures: ${found.length === 0 ? "ok" : `${found.length} wrong`}`,
  );
  process.exitCode = found.length === 0 ? 0 : 1;
}
