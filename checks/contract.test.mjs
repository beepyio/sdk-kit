// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Changes a copy of the contract in one place at a time: additions pass and are listed, anything else is refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareContracts, reportOf } from "./contract.mjs";
import { loadKit } from "./lib/kit.mjs";

const { document } = loadKit().contract;
const RESERVED = ["extra", "replayed"];
const { version: NOW } = document.info;
/** Higher than any version the contract will have soon, so that a new copy of it changes nothing here. */
const NEXT = "99.0.0";
const exactly = (text) => text.replaceAll(".", "\\.");

const compared = (change, version = NEXT) => {
  const newer = structuredClone(document);
  newer.info.version = version;
  change(newer, newer.components.schemas);
  return compareContracts(document, newer, RESERVED);
};
const all = (added) => Object.values(added).flat();
const post = (d) => d.paths["/v1/posts"].post;

test("the same contract has nothing to say", () => {
  const { breaking, added } = compareContracts(document, structuredClone(document), RESERVED);
  assert.deepEqual([breaking, all(added)], [[], []]);
});

test("new texts are no change of the API, but raise the version", () => {
  const change = (d, s) => (s.Post.description = "Another text.");
  const { breaking, added } = compared(change);
  assert.deepEqual([breaking, all(added)], [[], []]);
  assert.match(compared(change, NOW).breaking.join(), new RegExp(`info\\.version: is ${exactly(NOW)} after ${exactly(NOW)}`));
});

for (const [what, change, kind, says] of [
  ["an operation", (d) => (d.paths["/v1/tags"] = { get: { operationId: "listTags", responses: {} } }), "operations", "listTags (GET /v1/tags)"],
  ["a field", (d, s) => (s.Post.properties.mood = { type: "string" }), "fields", "Post.mood"],
  ["a field that is always there in an answer", (d, s) => { s.Channel.properties.mood = { type: "string" }; s.Channel.required.push("mood"); }, "fields", "Channel.mood"],
  ["a value of a list", (d, s) => s.Priority.enum.push("critical"), "values", 'Priority: "critical"'],
  ["an error code", (d, s) => s.ErrorCode.enum.push("too_loud"), "error codes", "too_loud"],
  ["an event", (d) => (d.webhooks["post.seen"] = structuredClone(d.webhooks["post.confirmed"])), "events", "post.seen"],
  ["a filter", (d) => d.paths["/v1/posts"].get.parameters.push({ name: "mood", in: "query", schema: { type: "string" } }), "fields", "listPosts query mood"],
  ["a longer title", (d, s) => (s.PostCreate.properties.title.maxLength += 1), "other", /PostCreate\.title: maxLength was \d+, is \d+/],
  ["a field that need not be sent any more", (d, s) => (s.RunStart.required = ["run_key"]), "other", "RunStart.title is no longer required"],
]) {
  test(`${what} may be added`, () => {
    const { breaking, added } = compared(change);
    assert.deepEqual(breaking, []);
    assert.ok(added[kind].some((text) => (says instanceof RegExp ? says.test(text) : text === says)), JSON.stringify(added));
  });
}

for (const [what, change, says] of [
  ["an operation that is gone", (d) => delete d.paths["/v1/key"].get, /getKey: the operation is gone/],
  ["an operation at another path", (d) => { d.paths["/v1/me"] = d.paths["/v1/key"]; delete d.paths["/v1/key"]; }, /getKey: was GET \/v1\/key, is GET \/v1\/me/],
  ["a field that is gone", (d, s) => delete s.Post.properties.text, /Post: the field text is gone/],
  ["a field with another type", (d, s) => (s.Run.properties.seq.type = "string"), /Run\.seq\.type: was "integer", is "string"/],
  ["a field that may be missing now", (d, s) => s.Post.required.shift(), /Post: \w+ is no longer always there/],
  ["a new field that must be sent", (d, s) => { s.PostCreate.properties.mood = { type: "string" }; s.PostCreate.required.push("mood"); }, /PostCreate: mood is now required, and it is new/],
  ["a value that is gone", (d, s) => s.Priority.enum.pop(), /Priority: the value "\w+" is gone/],
  ["a shorter title", (d, s) => (s.PostCreate.properties.title.maxLength -= 1), /PostCreate\.title: maxLength was \d+, is \d+, which allows less/],
  ["a new filter that must be given", (d) => d.paths["/v1/posts"].get.parameters.push({ name: "mood", in: "query", required: true, schema: {} }), /listPosts: the new parameter query mood is required/],
  ["a filter that is gone", (d) => d.paths["/v1/posts"].get.parameters.shift(), /listPosts: the parameter .* is gone/],
  ["an answer that is gone", (d) => delete post(d).responses["200"], /createPost\.responses: 200 is gone/],
  ["an event that is gone", (d) => delete d.webhooks["run.ended"], /event run\.ended: is gone/],
  ["another way to sign in", (d) => d.security.pop(), /security: was/],
  ["another address", (d) => (d.servers[0].url = "https://api.example.com"), /servers: https:\/\/api\.beepy\.io is gone/],
  ["a field named like the SDKs' own", (d, s) => (s.Post.properties.extra = { type: "string" }), /Post: has a field named "extra"/],
]) {
  test(`${what} is refused`, () => {
    const { breaking } = compared(change);
    assert.ok(breaking.some((text) => says.test(text)), `expected ${says}, got:\n${breaking.join("\n")}`);
  });
}

test("the report lists both, as Markdown", () => {
  const text = reportOf(compared((d, s) => { delete s.Post.properties.text; s.Post.properties.mood = {}; }));
  assert.equal(text, `Contract ${NOW} → ${NEXT}\n\n**Not an addition**\n\n- \`Post: the field text is gone\`\n\n**New fields**\n\n- \`Post.mood\``);
});
