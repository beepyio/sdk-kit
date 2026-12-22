// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Puts one fault at a time into a copy of the driver and expects a case to catch it: a kit that lets a fault through
// would let the same fault through in every SDK.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadKit } from "../../checks/lib/kit.mjs";
import { runKit } from "../../runner/run.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const installed = existsSync(join(here, "node_modules/@beepyio/sdk"));
const skip = installed ? false : "run npm ci --ignore-scripts --prefix drivers/typescript first";
const kit = loadKit();
const source = readFileSync(join(here, "driver.mjs"), "utf8");
const dir = mkdtempSync(join(tmpdir(), "beepy-kit-faults-"));
if (installed) symlinkSync(join(here, "node_modules"), join(dir, "node_modules"), "junction");
after(() => rmSync(dir, { recursive: true, force: true }));

/** Puts code between the SDK and the network. It sees `request` and `n`, the number of the request in this call. */
const onTheWay = (code) => [
  "      onRetry,\n    });",
  `      onRetry,\n      fetch: ((n) => async (request) => {\n        n += 1;\n        ${code}\n      })(0),\n    });`,
];
/** The same for an answer: `answer`, its `headers`, and its `body` as text. */
const onTheWayBack = (code) =>
  onTheWay(`const answer = await fetch(request);
        const headers = new Headers(answer.headers);
        let body = answer.status === 204 ? null : await answer.text();
        ${code}
        return new Response(body, { status: answer.status, headers });`);

const FAULTS = [
  {
    fault: "the idempotency key is dropped on a retry",
    change: onTheWay(`if (n > 1) request.headers.delete("idempotency-key"); return fetch(request);`),
    caughtBy: "retry.429-rate-limited-retry-after",
    says: /header idempotency-key is missing/,
  },
  {
    fault: "each try has a new idempotency key",
    change: onTheWay(`if (n > 1) request.headers.set("idempotency-key", crypto.randomUUID()); return fetch(request);`),
    caughtBy: "retry.5xx-then-ok",
    says: /header idempotency-key is ".*", before it was/,
  },
  {
    fault: "limit_exceeded is tried again",
    change: onTheWayBack(`body = body?.replace('"code":"limit_exceeded"', '"code":"rate_limited"');`),
    caughtBy: "retry.429-limit-exceeded",
    says: /one request too many: POST \/v1\/posts/,
  },
  {
    fault: "a redirect is followed",
    change: onTheWay(`return fetch(new Request(request, { redirect: "follow" }));`),
    caughtBy: "retry.redirect",
    says: /the redirect was followed/,
  },
  {
    fault: "an unknown field fails",
    change: [
      "  extra_keys: Object.keys(value ?? {}).filter((name) => !knownFields.get(type).includes(name)),",
      "  extra_keys: Object.keys(value ?? {}).map((name) => { if (!knownFields.get(type).includes(name)) throw new TypeError(`unknown field ${name}`); }).filter(Boolean),",
    ],
    caughtBy: "tolerant.unknown-field",
    says: /the call failed: config error "unknown field mood"/,
  },
  {
    fault: "an unknown value becomes a known one",
    change: onTheWayBack(`body = body?.replace('"priority":"critical"', '"priority":"normal"');`),
    caughtBy: "tolerant.unknown-values",
    says: /result\.priority is "normal", not "critical"/,
  },
  {
    fault: "Retry-After is not read",
    change: onTheWayBack(`headers.delete("retry-after");`),
    caughtBy: "retry.429-rate-limited-retry-after",
    says: /slept 1 s, not 2 s/,
  },
  {
    fault: "a wait above 10 s is waited for",
    change: onTheWayBack(`if (Number(headers.get("retry-after")) > 10) headers.set("retry-after", "10");`),
    caughtBy: "retry.wait-over-10",
    says: /slept 10 s after request 1, where the case has no sleep/,
  },
  {
    fault: "a busy API is asked again after 1 s",
    change: ["body: JSON.stringify({ s: ms / 1000 }),", "body: JSON.stringify({ s: ms === 5000 ? 1 : ms / 1000 }),"],
    caughtBy: "wait.busy",
    says: /slept 1 s, not 5 s/,
  },
  {
    fault: "a run key is put into the path as it is",
    change: onTheWay(`return fetch(new Request(request.url.replace("%2F", "/"), request));`),
    caughtBy: "runs.heartbeat",
    says: /the path is sent as \/v1\/runs\/deploy%3Aapi\/8841/,
  },
  {
    fault: "a field that was not given is sent as null",
    change: ["beepy.posts.create(a.body, keyOption(a))", "beepy.posts.create({ text: null, ...a.body }, keyOption(a))"],
    caughtBy: "posts.create.basic",
    says: /the body is .*"text":null/,
  },
  {
    fault: "a stored answer does not read as replayed",
    change: onTheWayBack(`headers.delete("idempotent-replayed");`),
    caughtBy: "posts.create.own-key-replayed",
    says: /replayed is false, not true/,
  },
  {
    fault: "Approve together with Deny counts as approved",
    change: ["result: a.question === undefined ? approved(a.ask ?? a.result)", `result: a.question === undefined ? (a.ask ?? a.result.ask).answer?.answers.confirm?.options?.includes("approve") === true`],
    caughtBy: "approved.table",
    says: /Approve together with another option: result is true, not false/,
  },
  {
    fault: "an error quotes the API key",
    change: [`return { type: "config", message };`, `return { type: "config", message: message + globalThis.lastKey };`],
    also: ["  try {\n    const beepy", "  globalThis.lastKey = client.api_key;\n  try {\n    const beepy"],
    caughtBy: "config.key-bad-character",
    says: /the API key is in the answer/,
  },
];

const play = async (file, only) => {
  const { results, faults } = await runKit({ kit, command: `"${process.execPath}" "${file}"`, only });
  assert.deepEqual(faults, []);
  return results.find((r) => r.id === only).why;
};

for (const [i, { fault, change, also, caughtBy, says }] of FAULTS.entries()) {
  test(`${caughtBy} catches: ${fault}`, { skip }, async () => {
    const before = await play(join(here, "driver.mjs"), caughtBy);
    assert.ok(!before.some((text) => says.test(text)), `the driver without the fault says the same:\n${before.join("\n")}`);
    const changed = [change, also].filter(Boolean).reduce((text, [from, to]) => {
      assert.equal(text.split(from).length, 2, `the place of the fault is not once in the driver: ${from}`);
      return text.replace(from, () => to);
    }, source);
    const file = join(dir, `driver-${i}.mjs`);
    writeFileSync(file, changed);
    const why = await play(file, caughtBy);
    assert.ok(why.some((text) => says.test(text)), `expected ${says}, got:\n${why.join("\n") || "the case passes"}`);
  });
}
