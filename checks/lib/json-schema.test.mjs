// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import assert from "node:assert/strict";
import { test } from "node:test";
import { localRefs, validate } from "./json-schema.mjs";

const document = { $defs: { name: { type: "string", minLength: 2 } } };
const check = (schema, value) => validate(schema, value, localRefs(document));

test("names the place and the reason", () => {
  const schema = {
    type: "object",
    required: ["id"],
    additionalProperties: false,
    properties: { id: { $ref: "#/$defs/name" }, tags: { type: "array", items: { type: "string" } } },
  };
  assert.deepEqual(check(schema, { id: "ab", tags: ["x"] }), []);
  assert.deepEqual(check(schema, { id: "a", tags: [1], other: 1 }), [
    "/other is not allowed here",
    "/id is shorter than 2",
    "/tags/0 is number, not string",
  ]);
  assert.deepEqual(check(schema, {}), ['/ has no "id"']);
});

test("oneOf wants exactly one form", () => {
  const schema = { oneOf: [{ type: "integer" }, { type: "number" }] };
  assert.deepEqual(check(schema, 1.5), []);
  assert.deepEqual(check(schema, 1), ["/ fits more than one form"]);
  assert.equal(check(schema, "x").length, 1);
});

test("a keyword it does not know is an error, never a pass", () => {
  assert.throws(() => check({ dependentRequired: {} }, {}), /"dependentRequired" is not supported/);
});

test("a reference that points nowhere is an error", () => {
  assert.throws(() => check({ $ref: "#/$defs/none" }, 1), /points nowhere/);
});
