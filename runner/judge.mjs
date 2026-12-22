// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Compares what a driver answered with what the case expects. The only place where an answer is judged.
import { isSeconds, secondsText } from "../mock/server.mjs";

const ERROR_TYPES = ["api", "network", "config", "webhook"];
/** A part of a key this long in an answer is a leak; a shorter one may be any word. */
const LEAK_LENGTH = 8;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v) => (v === undefined ? "nothing" : JSON.stringify(v));
const isFixture = (v) =>
  isObject(v) && typeof v.fixture === "string" && Object.keys(v).every((k) => k === "fixture" || k === "merge");

/**
 * The differences between a value and the expected one, each with its place. A missing key and null are equal. A
 * fixture means every field, in both directions; an object written in the case means the fields it lists.
 */
export function differences(got, want, fixtures, place = "result", every = false) {
  if (isFixture(want)) return differences(got, { ...fixtures.get(want.fixture), ...want.merge }, fixtures, place, true);
  const [a, b] = [got ?? null, want ?? null];
  if (Array.isArray(b)) {
    if (!Array.isArray(a)) return [`${place} is ${show(a)}, not a list`];
    if (a.length !== b.length) return [`${place} has ${a.length} entries, not ${b.length}`];
    return b.flatMap((item, i) => differences(a[i], item, fixtures, `${place}[${i}]`, every));
  }
  if (isObject(b)) {
    if (!isObject(a)) return [`${place} is ${show(a)}, not an object`];
    const names = every ? new Set([...Object.keys(b), ...Object.keys(a)]) : Object.keys(b);
    return [...names].flatMap((name) => differences(a[name], b[name], fixtures, `${place}.${name}`, every));
  }
  return a === b ? [] : [`${place} is ${show(a)}, not ${show(b)}`];
}

function retryDifferences(got, want) {
  if (!Array.isArray(got)) return ["the driver's answer has no list retries"];
  if (got.length !== want.length) return [`on_retry was called ${got.length} times, not ${want.length}: ${show(got)}`];
  return want.flatMap((w, i) => {
    const g = got[i] ?? {};
    const at = `retries[${i}]`;
    const found = [];
    for (const name of ["code", "reason", "next_try"]) {
      if (w[name] !== undefined && g[name] !== w[name]) found.push(`${at}.${name} is ${show(g[name])}, not ${show(w[name])}`);
    }
    if (!isSeconds(g.wait_s, w.wait_s)) found.push(`${at}.wait_s is ${show(g.wait_s)}, not ${secondsText(w.wait_s)}`);
    return found;
  });
}

function extraKeyDifferences(got, want) {
  if (!Array.isArray(got)) return ["the driver's answer has no list extra_keys"];
  const same = JSON.stringify([...got].sort()) === JSON.stringify([...want].sort());
  return same ? [] : [`extra_keys is ${show(got)}, not ${show(want)}`];
}

/** Every text inside a value, names of fields included. */
function textsIn(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (isObject(value)) return Object.entries(value).flatMap(([k, v]) => [k, ...textsIn(v)]);
  return [];
}

/** True when the key, or a longer piece of a key with spaces in it, is anywhere in the answer. */
export function holdsKey(answer, apiKey) {
  const pieces = [apiKey.trim(), ...apiKey.split(/\s+/).filter((p) => p.length >= LEAK_LENGTH)].filter((p) => p !== "");
  return textsIn(answer).some((text) => pieces.some((p) => text.includes(p)));
}

function errorDifferences(got, want, fixtures) {
  if (!isObject(got)) return ["the driver's answer has no error"];
  if (got.type === "driver") return [`the driver could not do its work: ${got.message}`];
  const text = `${got.type} error ${show(got.message)}`;
  if (!ERROR_TYPES.includes(got.type)) return [`the driver answered with the unknown error type ${show(got.type)}`];
  if (want === undefined) return [`the call failed: ${text}`];
  if (got.type !== want.type) return [`the error is ${text}, not of type ${want.type}`];
  const found = Object.keys(want).flatMap((name) => differences(got[name], want[name], fixtures, `error.${name}`));
  if (typeof got.message !== "string" || got.message === "") found.push("the error has no message");
  else if (got.type === "api" && got.message !== got.code) found.push(`the message is ${show(got.message)}, not the code ${show(got.code)}`);
  return found;
}

/** Everything in a driver's answer that is not what the case expects, one text each. */
export function judge({ answer, expect, apiKey, fixtures }) {
  const found = holdsKey(answer, apiKey) ? ["the API key is in the answer"] : [];
  if (answer.ok !== true && answer.ok !== false) return [...found, "the driver's answer has no ok"];
  if (answer.ok) {
    if (!expect.ok) return [...found, `the call returned ${show(answer.result)} instead of failing with ${show(expect.error)}`];
    found.push(...differences(answer.result, expect.result, fixtures));
    if (expect.replayed !== undefined && answer.replayed !== expect.replayed) {
      found.push(`replayed is ${show(answer.replayed)}, not ${expect.replayed}`);
    }
  } else {
    const wrong = errorDifferences(answer.error, expect.error, fixtures);
    found.push(...wrong);
    if (expect.ok || answer.error?.type !== expect.error.type) return found;
  }
  return [
    ...found,
    ...extraKeyDifferences(answer.extra_keys, expect.extra_keys ?? []),
    ...retryDifferences(answer.retries, expect.retries ?? []),
  ];
}
