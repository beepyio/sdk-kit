// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// A small SDK with its driver in one file, for the runner's own tests. Without an argument it does what the rules say;
// an argument names the one fault it has. It knows only what the cases of rules.test.mjs need.
import { createInterface } from "node:readline";

const fault = process.argv[2] ?? "none";
const has = (name) => fault === name;

class ApiError extends Error {
  constructor(status, code, problem, headers) {
    super(code);
    Object.assign(this, { status, code, problem, retryAfterS: secondsOf(headers) ?? problem?.retry_after_s ?? null });
  }
}
class NetworkError extends Error {}
class DriverError extends Error {}

const WHOLE = ["revision", "seq", "step_index", "step_count", "progress", "retry_after_s"];
const LONGEST_WAIT_S = 10;

function secondsOf(headers) {
  const text = headers.get("retry-after") ?? "";
  if (!/^\d+$/.test(text)) return null;
  const isLong = text.length > 9;
  if (isLong && has("a long Retry-After is passed over")) return null;
  if (isLong && has("a long Retry-After overflows")) return Number(BigInt.asIntN(32, BigInt(text)));
  return Number(text);
}

function decode(text) {
  if (has("3.0 is a wrong type") && /:\s*\d+\.0\b/.test(text)) return undefined;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  for (const name of WHOLE) {
    const number = value[name] ?? 0;
    if (Number.isInteger(number)) continue;
    if (!has("3.5 is cut to 3")) return undefined;
    value[name] = Math.trunc(number);
  }
  return value;
}

/** One client for one call: `clock` holds the kit's time, `retries` what a caller would hear. */
function sdk({ base_url: baseUrl, client, clock, retries }) {
  async function once({ method, path, body, key, timeoutS = client.timeout_s ?? 15 }) {
    const headers = { authorization: `Bearer ${client.api_key}`, "user-agent": "beepy-sdk-python/0.0.0 python/3.14" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (key !== undefined) headers["idempotency-key"] = key;
    try {
      const signal = AbortSignal.timeout(timeoutS * 1000);
      const answer = await fetch(`${baseUrl}${path}`, { method, headers, body: body && JSON.stringify(body), redirect: "manual", signal });
      const isRedirect = answer.status >= 300 && answer.status < 400;
      if (isRedirect && !has("the body of a redirect is read first")) {
        await answer.body?.cancel();
        throw new NetworkError("redirect");
      }
      const text = await answer.text();
      if (isRedirect) throw new NetworkError("redirect");
      return { status: answer.status, headers: answer.headers, text };
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      throw new NetworkError(error.name === "TimeoutError" ? "timeout" : "connection");
    }
  }

  const unreadable = ({ status, headers }) => new ApiError(status, `http_${status}`, null, headers);

  function checked(answer) {
    if (answer.status < 300) return answer;
    const body = decode(answer.text);
    const isProblem = typeof body?.code === "string" && typeof body.title === "string" && (body.code !== "" || has("an empty code is a code"));
    throw isProblem ? new ApiError(answer.status, body.code, body, answer.headers) : unreadable(answer);
  }

  const isWorthAnotherTry = (error) => {
    if (error instanceof NetworkError) return error.message !== "redirect";
    if (error.code === "idempotency_in_progress") return true;
    if (error.status === 429) return error.code === "rate_limited" || error.code === "http_429";
    return error.status >= 500 && error.code !== "feature_paused";
  };

  async function send(request, tries = client.max_tries ?? 3) {
    for (let n = 1; ; n += 1) {
      try {
        return checked(await once(request));
      } catch (error) {
        const waitS = error.retryAfterS ?? (n === 1 ? 1 : 2);
        if (n >= tries || !isWorthAnotherTry(error) || waitS > LONGEST_WAIT_S) throw error;
        retries.push({ ...told(error), wait_s: waitS, next_try: n + 1 });
        await clock.sleep(Math.max(0, waitS));
      }
    }
  }

  const read = (answer) => decode(answer.text) ?? raise(unreadable(answer));
  const isReplayed = ({ headers }, ownKey) =>
    (ownKey !== undefined || has("the header counts with any key")) && headers.get("idempotent-replayed") === "true" && !has("the header never counts");

  async function nothing(request, status) {
    const answer = await send(request);
    if (answer.status !== status && !has("any 2xx is done")) throw unreadable(answer);
    return { result: null };
  }

  function written(answer) {
    const result = read(answer);
    if (typeof result.id !== "string" && !has("the answer to a write needs no ID")) throw unreadable(answer);
    return result;
  }

  async function write(path, body, ownKey) {
    const answer = await send({ method: "POST", path, body, key: ownKey ?? crypto.randomUUID() });
    return { result: written(answer), replayed: isReplayed(answer, ownKey), status: answer.status };
  }

  function sameAsk(answer, askId) {
    const ask = read(answer);
    const id = ask.id ?? "";
    const isSame = has("IDs are compared letter by letter") ? id === askId : id.toLowerCase() === askId.toLowerCase();
    if (isSame || has("any ask will do") || (id === "" && has("an ask without an ID will do"))) return ask;
    throw unreadable(answer);
  }

  const getAsk = async (askId, tries) => sameAsk(await send({ method: "GET", path: `/v1/asks/${askId}` }, tries), askId);

  async function cancelAsk(askId) {
    try {
      return sameAsk(await send({ method: "DELETE", path: `/v1/asks/${askId}` }), askId);
    } catch (error) {
      if (error.problem?.ask && error.problem.ask.id !== askId && has("the ask in a problem is compared")) throw unreadable({ status: error.status, headers: new Headers() });
      throw error;
    }
  }

  async function waitOnce(askId, timeoutS) {
    const answer = await send({ method: "GET", path: `/v1/asks/${askId}/wait`, timeoutS }, 1);
    const ask = sameAsk(answer, askId);
    const seconds = secondsOf(answer.headers);
    return ask.retry_after_s == null && seconds > 0 ? { ...ask, retry_after_s: seconds } : ask;
  }

  const ended = (ask, replayed) => {
    const isKnown = ["pending", "answered", "expired", "cancelled"].includes(ask.status);
    const end = !isKnown && ask.answer && has("an answer makes any status answered") ? "answered" : ask.status;
    return { result: { ask, end: end === "pending" ? "open" : end }, replayed };
  };

  async function waitForAnswer(askId, timeoutS = 600, replayed = false) {
    const deadline = clock.nowMs + timeoutS * 1000;
    while (clock.nowMs < deadline) {
      const leftS = (deadline - clock.nowMs) / 1000;
      let pauseS = 5;
      try {
        const ask = await waitOnce(askId, Math.min(35, leftS));
        if (ask.status !== "pending") return ended(ask, replayed);
        pauseS = Math.max(1, ask.retry_after_s ?? 1);
      } catch (error) {
        const isBusy = error instanceof NetworkError ? error.message !== "redirect" : error.status === 429 || error.status >= 500;
        if (!isBusy) throw error;
      }
      await clock.sleep(Math.min(pauseS, leftS));
    }
    return ended(await getAsk(askId, has("the last read is tried again") ? 3 : 1), replayed);
  }

  async function createAndWait(body, ownKey, timeoutS) {
    const { result: ask, replayed } = await write("/v1/asks", body, ownKey);
    return ask.status === "pending" ? waitForAnswer(ask.id, timeoutS, replayed) : ended(ask, replayed);
  }

  function approved({ ask, result }) {
    const [value, end] = result === undefined ? [ask, "answered"] : [result.ask, result.end];
    const options = value.answer?.answers?.confirm?.options;
    const isAnswered = has("an answer is enough to approve") || (end === "answered" && value.status === "answered");
    return isAnswered && options?.length === 1 && options[0] === "approve";
  }

  const run = (key) => `/v1/runs/${encodeURIComponent(key)}`;
  return {
    "key.revoke": () => nothing({ method: "POST", path: "/v1/key/revoke" }, 204),
    "posts.create": (a) => write("/v1/posts", a.body, a.idempotency_key),
    "posts.resolve": async (a) => ({ result: written(await send({ method: "POST", path: `/v1/posts/${a.post_id}/resolve` })) }),
    "posts.retract": (a) => nothing({ method: "DELETE", path: `/v1/posts/${a.post_id}` }, 204),
    "asks.create": (a) => write("/v1/asks", a.body, a.idempotency_key),
    "asks.get": async (a) => ({ result: await getAsk(a.ask_id) }),
    "asks.cancel": async (a) => ({ result: await cancelAsk(a.ask_id) }),
    "asks.wait": async (a) => ({ result: await waitOnce(a.ask_id) }),
    "asks.wait_for_answer": (a) => waitForAnswer(a.ask_id, a.timeout_s),
    "asks.create_and_wait": (a) => createAndWait(a.body, a.idempotency_key, a.timeout_s),
    "runs.start": async (a) => {
      const { result, replayed, status } = await write("/v1/runs", a.body, a.idempotency_key);
      return { result, replayed: replayed || (status === 200 && !has("a 200 says nothing about a run")) };
    },
    "runs.update": (a) => nothing({ method: "PATCH", path: run(a.run), body: a.body }, 202),
    "runs.heartbeat": (a) => nothing({ method: "PATCH", path: run(a.run), body: {} }, 202),
    "runs.end": (a) => write(`${run(a.run)}/end`, a.body, a.idempotency_key),
    approved: async (a) => ({ result: approved(a) }),
  };
}

function raise(error) {
  throw error;
}

/** An error as the kit wants it. */
function told(error) {
  if (error instanceof ApiError) {
    const { message, status, code, problem, retryAfterS } = error;
    return { type: "api", message, status, code, problem, retry_after_s: retryAfterS };
  }
  if (error instanceof NetworkError) return { type: "network", message: error.message, reason: error.message };
  return { type: "driver", message: String(error?.stack ?? error) };
}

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
    const { result, replayed } = await sdk({ ...message, clock, retries })[message.op](message.args);
    return { ok: true, result, replayed, extra_keys: [], retries };
  } catch (error) {
    return { ok: false, error: told(error), extra_keys: [], retries };
  }
}

const OPS = Object.keys(sdk({}));
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const answer = message.cmd === "hello" ? { sdk: "python", version: "0.0.0", protocol: 1, ops: OPS } : { id: message.id, ...(await call(message)) };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
