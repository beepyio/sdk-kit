// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The driver of the small SDK in fake-sdk.mjs and of its test helper in fake-helper.mjs. Its argument names one fault.
import { createInterface } from "node:readline";
import { filled, lostRef } from "../checks/lib/refs.mjs";
import { FakeBeepy, signedEvent } from "./fake-helper.mjs";
import { DriverError, sdk, told } from "./fake-sdk.mjs";

/** Plays the lines of a test on one fake, each with an outcome of its own. */
async function playOnFake({ steps }) {
  const fake = new FakeBeepy();
  const outcomes = [];
  for (const line of steps) {
    try {
      const { args = {} } = line;
      let outcome = { result: null };
      const lost = lostRef(args, outcomes.map((o) => o.result));
      if (lost !== undefined) throw new DriverError(`line ${lost.result_of} returned nothing`);
      if (line.script !== undefined) fake.script(line.script, Object.values(args));
      else if (line.read !== undefined) outcome = { result: fake.read(line.read) };
      else outcome = await fake.call(line.op, filled(args, outcomes.map((o) => o.result)));
      outcomes.push({ ok: true, extra_keys: [], ...outcome });
    } catch (error) {
      outcomes.push({ ok: false, error: told(error), extra_keys: [] });
    }
  }
  return { result: outcomes };
}

const TESTING = {
  "testing.fake": playOnFake,
  "testing.signed_event": async ({ secret, type, data }) => ({ result: signedEvent(secret, type, data) }),
};

async function call(message) {
  const retries = [];
  const clock = {
    nowMs: message.now_ms,
    async sleep(s) {
      const headers = { "content-type": "application/json" };
      const answer = await fetch(`${message.kit_url}/__kit/sleep`, { method: "POST", headers, body: JSON.stringify({ s }) });
      if (!answer.ok) throw new DriverError(`the kit's sleep answered ${answer.status}`);
      clock.nowMs = (await answer.json()).now_ms;
    },
  };
  try {
    const { result, replayed } = await { ...sdk({ ...message, clock, retries }), ...TESTING }[message.op](message.args);
    return { ok: true, result, replayed, extra_keys: [], retries };
  } catch (error) {
    return { ok: false, error: told(error), extra_keys: [], retries };
  }
}

const OPS = [...Object.keys(sdk({})), ...Object.keys(TESTING)];
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const answer = message.cmd === "hello" ? { sdk: "python", version: "0.0.0", protocol: 1, ops: OPS } : { id: message.id, ...(await call(message)) };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
