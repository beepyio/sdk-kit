// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// A small SDK for the runner's own tests. Without an argument the program does what the rules say; an argument names the
// one fault it has. It knows only what the cases of rules.test.mjs and testing.test.mjs need.
import { createHmac } from "node:crypto";

const fault = process.argv[2] ?? "none";
export const has = (name) => fault === name;

export class ApiError extends Error {
  constructor(status, code, problem, headers) {
    super(code);
    Object.assign(this, { status, code, problem, retryAfterS: secondsOf(headers) ?? problem?.retry_after_s ?? null });
  }
}
/** The ask was made and does not show what was sent. */
export class DetailsError extends Error {
  constructor({ status, headers }, ask) {
    super("details_not_shown");
    Object.assign(this, { status, requestId: headers.get("x-request-id"), ask });
  }
}
export class NetworkError extends Error {
  constructor(reason, url) {
    super(reason);
    this.url = url;
  }
}
export class WebhookError extends Error {}
export class ConfigError extends Error {}
export class DriverError extends Error {}
/** A line of the user's test on the fake is wrong or missing; none of the SDK's errors. */
export class Mistake extends Error {}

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

/** Not compared in a title: control and bidi characters, which the API takes out, and every kind of space. */
const PASSED_OVER = /[\u0000-\u0020\u007f-\u00a0\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/g;
/** The same without the spaces that are not ASCII. */
const TAKEN_OUT = /[\u0000-\u0020\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** What is compared of a title. */
function titleOf({ title }) {
  if (typeof title !== "string") return undefined;
  if (has("titles are compared as they are")) return title;
  if (has("only the ASCII characters of a title are compared")) return title.replace(/[^!-~]/g, "");
  if (has("a title needs an ASCII character") && !/[!-~]/.test(title)) return undefined;
  const seen = title.replace(has("only ASCII spaces are passed over") ? TAKEN_OUT : PASSED_OVER, "");
  return has("titles are compared by their letters") ? seen.replace(/\P{L}/gu, "").toLowerCase() : seen;
}

/** The keys of the questions and of their options, in their order, as one text. */
function keysOf({ questions }) {
  if (!Array.isArray(questions)) return undefined;
  const ordered = (list) => (has("the order of the keys does not matter") ? list.sort() : list);
  const read = (key) => (has("keys are trimmed") ? key.trim() : has("keys are compared in lower case") ? key.toLowerCase() : key);
  const option = ({ key, label }) => (has("labels are compared") ? [read(key), label] : read(key));
  const options = (q) => (has("no options are not an empty list") ? q.options?.map(option) : ordered((q.options ?? []).map(option)));
  return JSON.stringify(ordered(questions.map((q) => [read(q.key), options(q) ?? null])));
}

/** True when the ask that came back is the one that was sent. */
function isThisAsk(ask, sent) {
  if (has("any new ask will do")) return true;
  if (has("a new ask must be pending") && ask.status !== "pending") return false;
  const [title, keys] = [titleOf(ask), keysOf(ask)];
  const isSameTitle = title !== undefined && title === titleOf(sent);
  const areSameKeys = keys !== undefined && keys === keysOf(sent);
  return (isSameTitle || has("only the keys are compared")) && (areSameKeys || has("only the title is compared"));
}

/** What the API gives back for a line of the details that was not sent. */
export const NOT_SENT = {
  runs_kind: null, about: null, where: null, changes: null, checks: null, permanent: false, tied: false, hidden_parts: 0, replaces: null,
};

/** True when the ask shows exactly the details that were sent. */
function showsDetails({ details: shown = null }, { details: sent = null }) {
  if (has("the details are not compared")) return true;
  if (sent === null) return !has("details nobody sent are a difference") || shown === null;
  if (shown === null) return has("an ask that shows no details will do");
  const names = has("only runs and where are compared") ? ["runs", "where"] : Object.keys({ runs: "", ...NOT_SENT, ...sent });
  if (has("an unknown line is a difference")) names.push(...Object.keys(shown));
  const read = (details, name) => {
    const value = details[name] ?? (has("a line that was not sent must be missing") ? null : (NOT_SENT[name] ?? null));
    if (typeof value !== "string") return value;
    if (name === "replaces" && !has("the replaced ask is compared letter by letter")) return value.toLowerCase();
    if (has("details are trimmed")) return value.trim();
    if (has("details are compared in lower case")) return value.toLowerCase();
    return has("details are compared as Unicode sees them") ? value.normalize("NFC") : value;
  };
  const isCut = (name) => has("a start of the command is enough") && name === "runs" && sent.runs.startsWith(shown.runs);
  const isLost = (name) => has("a line that is missing is no difference") && (shown[name] ?? null) === null;
  const isAdded = (name) => has("a line that was added is no difference") && sent[name] === undefined;
  return names.every((name) => read(sent, name) === read(shown, name) || isCut(name) || isLost(name) || isAdded(name));
}

/** What the API takes out of a line: characters nobody sees, and spaces at its ends. */
const HIDDEN = [
  /^ | $/u,
  /\p{Cc}/u,
  /\p{Cf}/u,
  /\p{Zl}|\p{Zp}/u,
  /[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\uffa0\ufff0-\ufff8]/u,
  /[\u{e0000}-\u{e0fff}]/u,
  /(?<!\p{So})[\ufe00-\ufe0f]/u,
];
const UNSEEN = ["spaces at the ends", "controls", "format characters", "line separators", "blank letters", "the characters above U+E0000", "variation selectors"];

/** Refuses a line that the API would change. */
function checkLines({ details }) {
  const names = ["about", "where", "changes", "checks"].filter((name) => !has(`the line ${name} is not checked`));
  if (has("runs is checked like a line")) names.push("runs");
  const looked = HIDDEN.filter((_, i) => !has(`${UNSEEN[i]} are passed over`));
  if (has("every variation selector is refused")) looked.push(/[\ufe00-\ufe0f]/u);
  for (const name of names) {
    if (looked.some((pattern) => pattern.test(details?.[name] ?? "x"))) throw new ConfigError(`details.${name} holds a character that Beepy takes out`);
  }
}

/** The decoded secret of a webhook. */
export function secretOf(text) {
  const plain = text.trim().replace(/^whsec_/, "");
  if (plain === "" || !/^[A-Za-z0-9+/]+={0,2}$/.test(plain)) throw new WebhookError("bad_secret");
  return Buffer.from(plain, "base64");
}
export const signatureOf = (secret, id, timestamp, payload) => `v1,${createHmac("sha256", secret).update(`${id}.${timestamp}.${payload}`).digest("base64")}`;

function verified({ secret, tolerance_s: toleranceS, headers, payload }, nowMs) {
  const [id, timestamp, signature] = ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => headers[name]);
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceS) throw new WebhookError("timestamp_out_of_tolerance");
  if (signature !== signatureOf(secretOf(secret), id, timestamp, payload)) throw new WebhookError("no_matching_signature");
  const event = JSON.parse(payload);
  return { id, ...event, ask: event.data.ask };
}

/** One client: `clock` holds its time, `retries` what a caller would hear, `fetch` sends a request. */
export function sdk({ base_url: baseUrl, client, clock, retries, fetch = globalThis.fetch }) {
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
        throw new NetworkError("redirect", baseUrl);
      }
      const text = await answer.text();
      if (isRedirect) throw new NetworkError("redirect", baseUrl);
      return { status: answer.status, headers: answer.headers, text };
    } catch (error) {
      if (error instanceof NetworkError) throw error;
      throw new NetworkError(error.name === "TimeoutError" ? "timeout" : "connection", baseUrl);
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

  async function send(request, tries = client.max_tries ?? 3, heard = retries) {
    for (let n = 1; ; n += 1) {
      try {
        return checked(await once(request));
      } catch (error) {
        const waitS = error.retryAfterS ?? (n === 1 ? 1 : 2);
        if (n >= tries || !isWorthAnotherTry(error) || waitS > LONGEST_WAIT_S) throw error;
        heard.push({ ...told(error), wait_s: waitS, next_try: n + 1 });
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
    if (has("any object is a written one")) return result;
    if (typeof result.id !== "string" && !has("the answer to a write needs no ID")) throw unreadable(answer);
    return result;
  }

  async function write(path, body, ownKey) {
    const answer = await send({ method: "POST", path, body, key: ownKey ?? crypto.randomUUID() });
    return { result: written(answer), replayed: isReplayed(answer, ownKey), status: answer.status, headers: answer.headers };
  }

  async function createAsk(body, ownKey) {
    checkLines(body);
    const sent = has("a line is forgotten") && body.details ? { ...body, details: { ...body.details, replaces: undefined } } : body;
    const made = await write("/v1/asks", sent, ownKey);
    if (!isThisAsk(made.result, body) && !has("any object is a written one")) {
      if (has("another ask is canceled")) await takeBack(made.result);
      throw unreadable(made);
    }
    if (!showsDetails(made.result, body)) throw new DetailsError(made, await takeBack(made.result));
    return made;
  }

  /** Cancels an ask nobody may say yes to, and returns it as it is then. */
  async function takeBack(ask) {
    if (has("an ask with other details stays open")) return ask;
    if (ask.status !== "pending" && !has("an ask that has ended is canceled")) return ask;
    try {
      const heard = has("on_retry hears of the cancel") ? retries : [];
      const canceled = await cancelAsk(ask.id, { tries: has("the cancel has the client's tries") ? undefined : 3, heard });
      return has("the error has the ask as it was made") ? ask : canceled;
    } catch (error) {
      if (has("a cancel that fails is the error")) throw error;
      const ended = error.problem?.ask;
      if (has("the ask of a late cancel is not read") || ended === undefined) return ask;
      return ended.id === ask.id || has("a late cancel may name any ask") ? ended : ask;
    }
  }

  function sameAsk(answer, askId) {
    const ask = read(answer);
    const id = ask.id ?? "";
    const isSame = has("IDs are compared letter by letter") ? id === askId : id.toLowerCase() === askId.toLowerCase();
    if (isSame || has("any ask will do") || (id === "" && has("an ask without an ID will do"))) return ask;
    throw unreadable(answer);
  }

  const getAsk = async (askId, tries) => sameAsk(await send({ method: "GET", path: `/v1/asks/${askId}` }, tries), askId);

  async function cancelAsk(askId, { tries, heard } = {}) {
    try {
      return sameAsk(await send({ method: "DELETE", path: `/v1/asks/${askId}` }, tries, heard), askId);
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
    const { result: ask, replayed } = await createAsk(body, ownKey);
    return ask.status === "pending" ? waitForAnswer(ask.id, timeoutS, replayed) : ended(ask, replayed);
  }

  function approved({ ask, result, question = "confirm", option = "approve" }) {
    const [value, end] = result === undefined ? [ask, "answered"] : [result.ask, result.end];
    const options = value.answer?.answers?.[question]?.options;
    const isAnswered = has("an answer is enough to approve") || (end === "answered" && value.status === "answered");
    return isAnswered && options?.length === 1 && options[0] === option;
  }

  function approvedFor({ runs, where = null, ...asked }) {
    if (has("approvedFor is never true") || (has("approvedFor takes the ask only") && asked.result !== undefined)) return false;
    if (has("approvedFor takes one line only") && runs.includes("\n")) return false;
    if (!approved(has("approvedFor asks for the usual question") ? { ask: asked.ask, result: asked.result } : asked) && !has("approvedFor does not look at the answer")) return false;
    const { details, changed = null } = asked.result === undefined ? asked.ask : asked.result.ask;
    if (changed !== null && !has("a changed ask is as good")) return false;
    const shown = details ?? null;
    if (shown === null) return has("an ask without details is enough") || (has("nothing is equal to nothing") && runs === "");
    if (runs === "" && !has("nothing is equal to nothing")) return false;
    const read = (text) => {
      if (text === null) return null;
      if (has("approvedFor trims")) return text.trim();
      if (has("approvedFor compares in lower case")) return text.toLowerCase();
      if (has("approvedFor passes over what nobody sees")) return text.replace(/\p{Cf}/gu, "");
      if (has("approvedFor cuts at the first line")) return text.split("\n")[0];
      return has("approvedFor compares as Unicode sees it") ? text.normalize("NFC") : text;
    };
    const isPlace =
      has("approvedFor does not look at the place") ||
      (where === null && has("a place only the ask names is passed over")) ||
      ((shown.where ?? null) === null && has("a place only the caller names is passed over")) ||
      ((where !== null || !has("approvedFor needs a place")) && read(where) === read(shown.where ?? null));
    return isPlace && (read(runs) === read(shown.runs) || has("approvedFor does not look at the command"));
  }

  const get = async (path) => ({ result: read(await send({ method: "GET", path })) });
  const run = (key) => `/v1/runs/${encodeURIComponent(key)}`;
  return {
    "key.revoke": () => nothing({ method: "POST", path: "/v1/key/revoke" }, 204),
    "key.get": () => get("/v1/key"),
    "channels.list": () => get("/v1/channels"),
    "posts.list": () => get("/v1/posts"),
    "posts.get": (a) => get(`/v1/posts/${a.post_id}`),
    "posts.create": (a) => write("/v1/posts", a.body, a.idempotency_key),
    "posts.resolve": async (a) => ({ result: written(await send({ method: "POST", path: `/v1/posts/${a.post_id}/resolve` })) }),
    "posts.retract": (a) => nothing({ method: "DELETE", path: `/v1/posts/${a.post_id}` }, 204),
    "asks.create": (a) => createAsk(a.body, a.idempotency_key),
    "asks.get": async (a) => ({ result: await getAsk(a.ask_id) }),
    "asks.cancel": async (a) => ({ result: await cancelAsk(a.ask_id) }),
    "asks.wait": async (a) => ({ result: await waitOnce(a.ask_id) }),
    "asks.wait_for_answer": (a) => waitForAnswer(a.ask_id, a.timeout_s),
    "asks.create_and_wait": (a) => createAndWait(a.body, a.idempotency_key, a.timeout_s),
    "runs.start": async (a) => {
      const { result, replayed, status } = await write("/v1/runs", a.body, a.idempotency_key);
      return { result, replayed: replayed || (status === 200 && !has("a 200 says nothing about a run")) };
    },
    "runs.get": (a) => get(run(a.run)),
    "runs.update": (a) => nothing({ method: "PATCH", path: run(a.run), body: a.body }, 202),
    "runs.heartbeat": (a) => nothing({ method: "PATCH", path: run(a.run), body: {} }, 202),
    "runs.end": (a) => write(`${run(a.run)}/end`, a.body, a.idempotency_key),
    request: async (a) => ({ result: { json: decode((await send({ method: a.method, path: a.path, body: a.json, key: a.idempotency_key })).text) } }),
    approved: async (a) => ({ result: approved(a) }),
    approved_for: async (a) => ({ result: approvedFor(a) }),
    "webhook.verify": async (a) => ({ result: verified(a, clock.nowMs) }),
  };
}

function raise(error) {
  throw error;
}

/** An error as the kit wants it. */
export function told(error) {
  if (error instanceof ApiError) {
    const { message, status, code, problem, retryAfterS } = error;
    return { type: "api", message, status, code, problem, retry_after_s: retryAfterS };
  }
  if (error instanceof DetailsError) {
    const { message, status, requestId, ask } = error;
    return { type: "details", message, status, code: message, request_id: requestId, ask };
  }
  if (error instanceof ConfigError) return { type: "config", message: error.message };
  if (error instanceof NetworkError) return { type: "network", message: error.message, url: error.url, reason: error.message };
  if (error instanceof WebhookError) return { type: "webhook", message: error.message, reason: error.message };
  if (error instanceof Mistake) return { type: "mistake", message: error.message };
  return { type: "driver", message: String(error?.stack ?? error) };
}
