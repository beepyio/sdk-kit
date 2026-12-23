#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The contract guard: a newer contract may only add to the older one. `node checks/contract.mjs <newer file> [<older file>]`
// lists what was added and fails on anything that a released SDK could trip over. What it cannot judge, it refuses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { contractOf } from "./lib/contract.mjs";
import { isMain, KIT_ROOT } from "./lib/kit.mjs";
import { parseYaml } from "./lib/yaml.mjs";

/** Words for people: a change in them changes no call. */
const TEXT = new Set(["description", "summary", "example", "examples", "title", "externalDocs", "tags"]);
/** Objects whose keys are names of the API: a new key is an addition. */
const NAMES = new Set(["paths", "webhooks", "responses", "headers", "content", "schemas", "parameters", "securitySchemes", "requestBodies"]);
/** Limits: `1` when a higher number allows more, `-1` when a lower one does. */
const LIMITS = { maxLength: 1, maxItems: 1, maxProperties: 1, maximum: 1, minLength: -1, minItems: -1, minProperties: -1, minimum: -1 };
const METHODS = ["get", "put", "post", "delete", "patch"];

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v) => (v === undefined ? "nothing" : JSON.stringify(v));

/** The component schemas a caller sends and the ones the API sends, each with all it leads to. */
function schemasByDirection({ document, resolveRef }) {
  const reach = (start) => {
    const found = new Set();
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (isObject(value)) {
        if (typeof value.$ref === "string" && !found.has(value.$ref)) {
          found.add(value.$ref);
          walk(resolveRef(value.$ref));
        }
        Object.values(value).forEach(walk);
      }
    };
    walk(start);
    return found;
  };
  const items = Object.values(document.paths);
  const operations = items.flatMap((item) => METHODS.map((method) => item[method]).filter(Boolean));
  return {
    sent: reach([items.map((i) => i.parameters), operations.map((o) => [o.parameters, o.requestBody])]),
    // An event is the API's request to the receiver, so its body is something the API sends.
    received: reach([operations.map((o) => o.responses), document.webhooks]),
  };
}

/** Version numbers as `a > b`. */
function isHigher(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] > y[i];
}

/**
 * Compares two parsed contracts. `breaking` holds what is no addition, `added` what is new, by kind.
 */
export function compareContracts(older, newer, reservedNames) {
  const breaking = [];
  const added = { operations: [], fields: [], values: [], "error codes": [], events: [], other: [] };
  const [was, is] = [older, newer].map(contractOf);
  const { sent, received } = schemasByDirection(is);
  const directionOf = (name) => {
    const ref = `#/components/schemas/${name}`;
    if (!sent.has(ref)) return "never";
    return received.has(ref) ? "both" : "only";
  };

  const refuse = (place, why) => breaking.push(`${place}: ${why}`);

  function required(a = [], b = [], place, { sending, newFields }) {
    for (const name of a) {
      if (b.includes(name)) continue;
      if (sending === "only") added.other.push(`${place}.${name} is no longer required`);
      else refuse(place, `${name} is no longer always there`);
    }
    for (const name of b) {
      if (a.includes(name) || sending === "never") continue;
      refuse(place, `${name} is now required${newFields.includes(name) ? ", and it is new" : ""}`);
    }
  }

  function values(a, b, place) {
    for (const v of a) if (!b.includes(v)) refuse(place, `the value ${show(v)} is gone`);
    const list = place === "ErrorCode" ? added["error codes"] : added.values;
    for (const v of b) if (!a.includes(v)) list.push(place === "ErrorCode" ? String(v) : `${place}: ${show(v)}`);
  }

  function parameters(a = [], b = [], place, sending) {
    const key = (contract) => (p) => {
      const { name, in: where } = contract.follow(p);
      return `${where} ${name}`;
    };
    const [before, after] = [new Map(a.map((p) => [key(was)(p), p])), new Map(b.map((p) => [key(is)(p), p]))];
    for (const [name, p] of before) {
      if (after.has(name)) compare(p, after.get(name), `${place} ${name}`, sending);
      else refuse(place, `the parameter ${name} is gone`);
    }
    for (const [name, p] of after) {
      if (before.has(name)) continue;
      if (is.follow(p).required === true) refuse(place, `the new parameter ${name} is required`);
      else added.fields.push(`${place} ${name}`);
    }
  }

  /** `sending`: "only" for what a caller sends, "never" for what the API sends, "both" for a schema used in both. */
  function compare(a, b, place, sending) {
    if (isDeepStrictEqual(a, b)) return;
    if (!isObject(a) || !isObject(b)) {
      if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) a.forEach((v, i) => compare(v, b[i], `${place}[${i}]`, sending));
      else refuse(place, `was ${show(a)}, is ${show(b)}`);
      return;
    }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (TEXT.has(key) || key.startsWith("x-")) continue;
      const [x, y] = [a[key], b[key]];
      if (isDeepStrictEqual(x, y)) continue;
      const at = place === "" ? key : `${place}.${key}`;
      if (key === "properties" && isObject(x) && isObject(y)) fields(x, y, place, sending);
      else if (key === "required" && (Array.isArray(x) || Array.isArray(y))) {
        const newFields = Object.keys(b.properties ?? {}).filter((n) => !Object.hasOwn(a.properties ?? {}, n));
        required(x, y, place, { sending, newFields });
      } else if (key === "enum" && Array.isArray(x) && Array.isArray(y)) values(x, y, place);
      else if (LIMITS[key] !== undefined) limit(key, x, y, place, sending);
      else if (key === "parameters" && Array.isArray(x ?? y)) parameters(x, y, place, "only");
      else if (NAMES.has(key) && isObject(x) && isObject(y)) names(x, y, at, sending);
      else if (key === "default") added.other.push(`${place}: the default was ${show(x)}, is ${show(y)}`);
      else compare(x, y, at, key === "requestBody" ? "only" : sending);
    }
  }

  function fields(x, y, place, sending) {
    for (const name of Object.keys(x)) {
      if (Object.hasOwn(y, name)) compare(x[name], y[name], `${place}.${name}`, sending);
      else refuse(place, `the field ${name} is gone`);
    }
    for (const name of Object.keys(y)) if (!Object.hasOwn(x, name)) added.fields.push(`${place}.${name}`);
  }

  function limit(key, x, y, place, sending) {
    const text = `${key} was ${x ?? "not there"}, is ${y ?? "not there"}`;
    const looser = y === undefined || (x !== undefined && (y - x) * LIMITS[key] > 0);
    if (sending === "never" || looser) added.other.push(`${place}: ${text}`);
    else refuse(place, `${text}, which allows less`);
  }

  function names(x, y, place, sending) {
    for (const name of Object.keys(x)) {
      if (Object.hasOwn(y, name)) compare(x[name], y[name], `${place}.${name}`, sending);
      else refuse(place, `${name} is gone`);
    }
    for (const name of Object.keys(y)) if (!Object.hasOwn(x, name)) added.other.push(`${place}.${name}`);
  }

  // Operations by their ID, so that a path is only the place where one is found.
  for (const [id, a] of was.operations) {
    const b = is.operations.get(id);
    if (b === undefined) refuse(id, "the operation is gone");
    else if (a.method !== b.method || a.path !== b.path) refuse(id, `was ${a.method} ${a.path}, is ${b.method} ${b.path}`);
    else {
      parameters(older.paths[a.path].parameters, newer.paths[b.path].parameters, id, "only");
      compare(a.op, b.op, id, "never");
    }
  }
  for (const [id, { method, path }] of is.operations) if (!was.operations.has(id)) added.operations.push(`${id} (${method} ${path})`);

  for (const name of was.eventTypes) {
    if (is.eventTypes.includes(name)) compare(older.webhooks[name], newer.webhooks[name], `event ${name}`, "never");
    else refuse(`event ${name}`, "is gone");
  }
  added.events.push(...is.eventTypes.filter((name) => !was.eventTypes.includes(name)));

  for (const part of new Set([...Object.keys(older.components), ...Object.keys(newer.components)])) {
    const [x, y] = [older.components[part] ?? {}, newer.components[part] ?? {}];
    if (part !== "schemas") {
      names(x, y, part, part === "parameters" || part === "requestBodies" ? "only" : "never");
      continue;
    }
    for (const name of Object.keys(x)) {
      if (y[name] === undefined) refuse(name, "the schema is gone");
      else compare(x[name], y[name], name, directionOf(name));
    }
    added.other.push(...Object.keys(y).filter((name) => x[name] === undefined).map((name) => `the schema ${name}`));
  }

  for (const key of new Set([...Object.keys(older), ...Object.keys(newer)])) {
    if (["info", "paths", "webhooks", "components", "tags", "externalDocs"].includes(key) || key.startsWith("x-")) continue;
    if (key === "servers") {
      const urls = (contract) => (contract.servers ?? []).map((s) => s.url);
      for (const url of urls(older)) if (!urls(newer).includes(url)) refuse("servers", `${url} is gone`);
    } else compare(older[key], newer[key], key, "both");
  }

  // The SDKs use these two names for themselves.
  for (const [name, schema] of Object.entries(is.schemas)) {
    const taken = Object.keys(is.object(schema)?.properties ?? {}).filter((n) => reservedNames.includes(n));
    for (const n of taken) refuse(name, `has a field named "${n}", a name the SDKs use for themselves`);
  }

  if (!isDeepStrictEqual(older, newer) && !isHigher(newer.info.version, older.info.version)) {
    refuse("info.version", `is ${newer.info.version} after ${older.info.version}: every change raises it`);
  }
  return { from: older.info.version, to: newer.info.version, breaking, added };
}

/** The result as Markdown, for a terminal and for a pull request. */
export function reportOf({ from, to, breaking, added }) {
  const list = (title, rows) => (rows.length === 0 ? [] : ["", `**${title}**`, "", ...rows.map((r) => `- \`${r.replaceAll("`", "'")}\``)]);
  const kinds = Object.entries(added).flatMap(([kind, rows]) => list(kind === "other" ? "Other changes" : `New ${kind}`, rows));
  return [
    `Contract ${from} → ${to}`,
    ...list("Not an addition", breaking),
    ...(kinds.length === 0 && breaking.length === 0 ? ["", "Only texts changed."] : kinds),
  ].join("\n");
}

if (isMain(import.meta.url)) {
  const [newer, older = join(KIT_ROOT, "contract/public.v1.yaml")] = process.argv.slice(2);
  if (newer === undefined) {
    console.error("node checks/contract.mjs <newer file> [<older file>]");
    process.exitCode = 2;
  } else {
    const { reserved_names: reserved } = JSON.parse(readFileSync(join(KIT_ROOT, "interface/models.json"), "utf8"));
    const result = compareContracts(...[older, newer].map((file) => parseYaml(readFileSync(file, "utf8"))), reserved);
    console.log(reportOf(result));
    process.exitCode = result.breaking.length === 0 ? 0 : 1;
  }
}
