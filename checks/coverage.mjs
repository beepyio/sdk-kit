#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks that nothing of the contract is forgotten: `node checks/coverage.mjs`. Five lines, each true or false.
import { fixtureNames, isMain, KIT_ROOT, loadKit, stepsOf } from "./lib/kit.mjs";

/** The error codes the retry rules name. */
export const RETRY_CODES = ["rate_limited", "limit_exceeded", "idempotency_in_progress", "feature_paused", "invalid_api_key"];
const ROUND_TRIP = "models.round-trip";
const twice = (list) => [...new Set(list.filter((x, i) => list.indexOf(x) !== i))];

/** 1. Every operation of the contract is built or left out with a reason, and only one of the two. */
function operations(kit) {
  const { ops } = kit.interface;
  const built = new Set(ops.flatMap((o) => (Array.isArray(o.operations) ? o.operations.map((x) => x.operationId) : [])));
  const left = kit.leftOut.map((r) => r.operationId);
  const all = [...kit.contract.operations.keys()];
  return [
    ...all.filter((id) => !built.has(id) && !left.includes(id)).map((id) => `${id} is neither built nor left out`),
    ...left.filter((id) => built.has(id)).map((id) => `${id} is built and left out`),
    ...[...built, ...left].filter((id) => !all.includes(id)).map((id) => `${id} is not in the contract`),
    ...twice(left).map((id) => `${id} is left out twice`),
    ...kit.leftOut.filter((r) => typeof r.reason !== "string" || r.reason.trim() === "").map((r) => `${r.operationId} has no reason`),
  ];
}

/** 2. Every op has a case; every case names ops that exist. */
function cases(kit) {
  const known = kit.interface.ops.map((o) => o.op);
  // A case of the test helper shows what the helper does with a call, not what the call sends.
  const shown = ({ id, ops = [] }) => (id.startsWith("testing.") ? ops.filter((op) => op.startsWith("testing.")) : ops);
  const named = new Set(kit.cases.flatMap((c) => shown(c.data)));
  if (kit.vectors.vectors.length > 0) named.add("webhook.verify");
  return [
    ...known.filter((op) => !named.has(op)).map((op) => `${op} has no case`),
    ...[...named].filter((op) => !known.includes(op)).map((op) => `a case names "${op}", which does not exist`),
  ];
}

/** 3. Every returned type has a full fixture with every property of its schema, and the round trip reads it. */
function fixtures(kit) {
  const { contract, models } = kit;
  const found = [];
  const byName = new Map(kit.fixtures.map((f) => [f.name, f.data]));
  const roundTrip = kit.cases.find((c) => c.data.id === ROUND_TRIP);
  const read = new Set(roundTrip === undefined ? [] : fixtureNames(stepsOf(roundTrip.data)));
  const full = models.returned.filter((t) => t.full_fixture !== undefined);
  const haveOwn = new Set(full.flatMap((t) => [t.contract].flat()));
  if (roundTrip === undefined) found.push(`there is no case ${ROUND_TRIP}`);

  /** Places a schema has and the values do not. A type with a full fixture of its own is looked at there. */
  const missing = (schema, values, place) => {
    const name = schema.$ref?.split("/").at(-1);
    if (place !== "" && haveOwn.has(name)) return [];
    const form = contract.onlyForm(schema);
    if (form === undefined) return [];
    if (form.type !== undefined && [form.type].flat().includes("array")) return missing(form.items, values.flat(), `${place}[]`);
    const object = contract.object(form);
    if (object === undefined) {
      const entry = form.additionalProperties;
      return typeof entry === "object" ? missing(entry, values.flatMap((v) => Object.values(v)), `${place}.*`) : [];
    }
    return Object.entries(object.properties).flatMap(([key, inner]) => {
      const own = values.map((v) => v?.[key]).filter((v) => v !== undefined && v !== null);
      const at = `${place}.${key}`;
      return own.length === 0 ? [at.slice(1)] : missing(inner, own, at);
    });
  };

  for (const type of full) {
    const data = byName.get(type.full_fixture);
    if (data === undefined) {
      found.push(`${type.name} has no fixtures/${type.full_fixture}.json`);
      continue;
    }
    // The fixture's name says which of the three pages it is.
    const schema = contract.schemaAt([type.contract].flat()[0]);
    const absent = missing(schema, [data], "");
    if (absent.length > 0) found.push(`fixtures/${type.full_fixture}.json has no value for ${absent.join(", ")}`);
    if (roundTrip !== undefined && !read.has(type.full_fixture)) found.push(`${ROUND_TRIP} does not read ${type.full_fixture}`);
  }
  return found;
}

/** 4. Every event type is in a vector or a fixture; every code the retry rules name is in the contract. */
function eventsAndCodes(kit) {
  const typeOf = (text) => {
    try {
      return JSON.parse(text)?.type;
    } catch {
      return undefined; // a vector may carry a body that is not JSON on purpose
    }
  };
  const payloads = kit.vectors.vectors.flatMap((v) => [v.payload, ...stepsOf(v).map((step) => step.payload)]);
  const shown = new Set([...payloads.map(typeOf), ...kit.fixtures.map((f) => f.data?.type)]);
  const codes = kit.contract.schemas.ErrorCode.enum;
  return [
    ...kit.contract.eventTypes.filter((t) => !shown.has(t)).map((t) => `event ${t} is in no vector and no fixture`),
    ...RETRY_CODES.filter((c) => !codes.includes(c)).map((c) => `the contract has no error code ${c}`),
  ];
}

/** 5. No returned type has a property with a name the SDKs use for themselves. */
function reservedNames(kit) {
  const { contract, models } = kit;
  return models.returned.flatMap((type) =>
    [type.contract].flat().flatMap((place) => {
      const names = Object.keys(contract.object(contract.onlyForm(contract.schemaAt(place))).properties);
      return names.filter((n) => models.reserved_names.includes(n)).map((n) => `${place} has a property named "${n}"`);
    }),
  );
}

export const LINES = [
  ["every operation is built or left out with a reason", operations],
  ["every op has a case, every case names real ops", cases],
  ["every returned type has a full fixture, read by the round trip", fixtures],
  ["every event type is shown, every retry code exists", eventsAndCodes],
  ["no returned type uses a reserved name", reservedNames],
];

/** The coverage file of an SDK: every op is there, and what it calls built is what its driver can call. */
export function sdkFindings(kit, file, driverOps) {
  const known = kit.interface.ops.map((o) => o.op);
  const rows = Object.entries(file?.ops ?? {});
  const built = rows.filter(([, r]) => r.status === "built").map(([op]) => op);
  return [
    ...known.filter((op) => !Object.hasOwn(file?.ops ?? {}, op)).map((op) => `${op} is not in the file`),
    ...rows.filter(([op]) => !known.includes(op)).map(([op]) => `${op} is no op of the kit`),
    ...rows.filter(([, r]) => !["built", "left_out"].includes(r.status)).map(([op]) => `${op} is neither built nor left_out`),
    ...rows
      .filter(([, r]) => r.status === "left_out" && (typeof r.reason !== "string" || r.reason.trim() === ""))
      .map(([op]) => `${op} is left out without a reason`),
    ...built.filter((op) => !driverOps.includes(op)).map((op) => `${op} is built, but the driver does not have it`),
    ...driverOps.filter((op) => known.includes(op) && !built.includes(op)).map((op) => `the driver has ${op}, which the file does not call built`),
  ];
}

/** The five lines with what is missing in each. */
export function coverage(kit) {
  return LINES.map(([title, check], i) => ({ line: i + 1, title, missing: check(kit) }));
}

if (isMain(import.meta.url)) {
  const results = coverage(loadKit(process.argv[2] ?? KIT_ROOT));
  for (const { line, title, missing } of results) {
    console.log(`${missing.length === 0 ? "ok  " : "FAIL"} ${line}. ${title}`);
    for (const text of missing) console.log(`       ${text}`);
  }
  process.exitCode = results.every((r) => r.missing.length === 0) ? 0 : 1;
}
