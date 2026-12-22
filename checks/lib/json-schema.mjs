// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks a value against the part of JSON Schema (2020-12) that the case schema and the contract use. A keyword it does
// not know is an error, so a schema never looks checked where it is not.
import { isDeepStrictEqual } from "node:util";

/** Keywords that describe and never decide. */
const NOTES = new Set(["$schema", "$id", "$defs", "title", "description", "default", "example", "examples", "format", "deprecated", "readOnly"]);

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const hasType = (v, t) => (t === "integer" ? Number.isInteger(v) : typeOf(v) === t);
const isObject = (v) => typeOf(v) === "object";
const length = (s) => [...s].length;

const RULES = {
  type: (v, t) => ([t].flat().some((x) => hasType(v, x)) ? null : `is ${typeOf(v)}, not ${[t].flat().join(" or ")}`),
  const: (v, c) => (isDeepStrictEqual(v, c) ? null : `is not ${JSON.stringify(c)}`),
  enum: (v, list) => (list.some((x) => isDeepStrictEqual(v, x)) ? null : `${JSON.stringify(v)} is not one of ${list.join(", ")}`),
  minLength: (v, n) => (typeof v !== "string" || length(v) >= n ? null : `is shorter than ${n}`),
  maxLength: (v, n) => (typeof v !== "string" || length(v) <= n ? null : `is longer than ${n}`),
  pattern: (v, p) => (typeof v !== "string" || new RegExp(p, "u").test(v) ? null : `does not match ${p}`),
  minimum: (v, n) => (typeof v !== "number" || v >= n ? null : `is below ${n}`),
  maximum: (v, n) => (typeof v !== "number" || v <= n ? null : `is above ${n}`),
  minItems: (v, n) => (!Array.isArray(v) || v.length >= n ? null : `has fewer than ${n} items`),
  maxItems: (v, n) => (!Array.isArray(v) || v.length <= n ? null : `has more than ${n} items`),
  uniqueItems: (v, on) =>
    !on || !Array.isArray(v) || new Set(v.map((x) => JSON.stringify(x))).size === v.length ? null : "has an item twice",
  minProperties: (v, n) => (!isObject(v) || Object.keys(v).length >= n ? null : `has fewer than ${n} fields`),
  maxProperties: (v, n) => (!isObject(v) || Object.keys(v).length <= n ? null : `has more than ${n} fields`),
};

/**
 * Lists what is wrong with `value`, one text per finding, each starting with the place (`/timeline/0/request`).
 * `resolve` turns a `$ref` into its schema.
 */
export function validate(schema, value, resolve, place = "") {
  if (schema === true) return [];
  if (schema === false) return [`${place || "/"} is not allowed here`];
  const found = [];
  const add = (why) => found.push(`${place || "/"} ${why}`);
  const inner = (s, v, p) => validate(s, v, resolve, p);

  for (const [keyword, arg] of Object.entries(schema)) {
    if (NOTES.has(keyword) || keyword.startsWith("x-")) continue;
    if (Object.hasOwn(RULES, keyword)) {
      const why = RULES[keyword](value, arg);
      if (why !== null) add(why);
      continue;
    }
    switch (keyword) {
      case "$ref":
        found.push(...inner(resolve(arg), value, place));
        break;
      case "allOf":
        for (const s of arg) found.push(...inner(s, value, place));
        break;
      case "anyOf":
      case "oneOf": {
        const results = arg.map((s) => inner(s, value, place));
        const good = results.filter((r) => r.length === 0).length;
        if (good === 0) found.push(...results.reduce((a, b) => (b.length < a.length ? b : a)));
        else if (keyword === "oneOf" && good > 1) add("fits more than one form");
        break;
      }
      case "required":
        if (isObject(value)) for (const k of arg) if (!Object.hasOwn(value, k)) add(`has no "${k}"`);
        break;
      case "properties":
        if (isObject(value)) {
          for (const [k, s] of Object.entries(arg)) {
            if (Object.hasOwn(value, k)) found.push(...inner(s, value[k], `${place}/${k}`));
          }
        }
        break;
      case "propertyNames":
        if (isObject(value)) for (const k of Object.keys(value)) found.push(...inner(arg, k, `${place}/${k} (name)`));
        break;
      case "additionalProperties":
        if (isObject(value)) {
          for (const k of Object.keys(value)) {
            if (!Object.hasOwn(schema.properties ?? {}, k)) found.push(...inner(arg, value[k], `${place}/${k}`));
          }
        }
        break;
      case "items":
        if (Array.isArray(value)) value.forEach((v, i) => found.push(...inner(arg, v, `${place}/${i}`)));
        break;
      default:
        throw new Error(`schema keyword "${keyword}" is not supported (at ${place || "/"})`);
    }
  }
  return found;
}

/** Resolves `#/a/b` inside one document. */
export function localRefs(document) {
  return (ref) => {
    if (!ref.startsWith("#/")) throw new Error(`reference "${ref}" leaves the document`);
    let at = document;
    for (const part of ref.slice(2).split("/")) {
      at = at?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    if (at === undefined) throw new Error(`reference "${ref}" points nowhere`);
    return at;
  };
}
