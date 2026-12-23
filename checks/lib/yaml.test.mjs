// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseYaml } from "./yaml.mjs";

test("reads the style of the contract", () => {
  const text = [
    "# a comment",
    "a: 1.0.0",
    "b: 'it''s: text'",
    "c:",
    "  -",
    "    d: \"tab\\t\"",
    "    e: []",
    "  - 25",
    "f:",
    "- x",
    "'429': true",
    "/v1/posts/{post_id}:",
    "  text: |",
    "    one",
    "",
    "      two # not a comment",
    "  cut: |-",
    "    end",
    "g: null",
    "h:",
  ].join("\n");
  assert.deepEqual(parseYaml(text), {
    a: "1.0.0",
    b: "it's: text",
    c: [{ d: "tab\t", e: [] }, 25],
    f: ["x"],
    429: true,
    "/v1/posts/{post_id}": { text: "one\n\n  two # not a comment\n", cut: "end" },
    g: null,
    h: null,
  });
});

for (const [what, text] of [
  ["a flow mapping", "a: { b: 1 }"],
  ["a flow list", "a: [1, 2]"],
  ["an anchor", "a: &x 1"],
  ["an alias", "a: *x"],
  ["a tag", "a: !!str 1"],
  ["a folded block", "a: >\n  b"],
  ["a comment after a value", "a: b # c"],
  ["a mapping on the line of its dash", "- a: 1"],
  ["a key written twice", "a: 1\na: 2"],
  ["an unquoted yes", "a: yes"],
  ["an unquoted hex number", "a: 0x1f"],
  ["an unquoted number with a leading zero", "a: 010"],
  ["an unquoted time", "a: 12:30"],
  ["a line that goes back halfway", "a:\n    b: 1\n  c: 2"],
  ["a quote that does not close", "a: 'b"],
]) {
  test(`refuses ${what}`, () => assert.throws(() => parseYaml(text), /^Error: line \d+: /));
}
