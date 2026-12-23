// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The mock API: plays the timeline of one call at a time and notes every difference. It listens on 127.0.0.1 only.
import { createServer } from "node:http";
import { isDeepStrictEqual } from "node:util";

/** Sleeps this close are equal, and a sleep this short is none. */
export const SLEEP_TOLERANCE_S = 0.001;
const MAX_BODY_BYTES = 1_000_000;
/** The length a redirect names for a body that is cut or never sent. */
const NAMED_BYTES = 100;

const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));

/** True when `s` is the number `want`, or inside `{min, max}`. */
export function isSeconds(s, want) {
  const { min, max } = typeof want === "number" ? { min: want, max: want } : want;
  // The small part above the tolerance is what adding decimal numbers may leave.
  return typeof s === "number" && s >= min - SLEEP_TOLERANCE_S - 1e-9 && s <= max + SLEEP_TOLERANCE_S + 1e-9;
}

export const secondsText = (want) => (typeof want === "number" ? `${want} s` : `${want.min} to ${want.max} s`);

/** Header names in lower case; a header sent twice shows both values, so it equals no single one. */
function headersOf(raw) {
  const headers = new Map();
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i].toLowerCase();
    headers.set(name, headers.has(name) ? `${headers.get(name)}, ${raw[i + 1]}` : raw[i + 1]);
  }
  return headers;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    request.on("data", (part) => {
      size += part.length;
      if (size > MAX_BODY_BYTES) reject(new Error("the body is too large"));
      else parts.push(part);
    });
    request.on("end", () => resolve(Buffer.concat(parts)));
    request.on("error", reject);
  });
}

function parseJson(bytes) {
  try {
    return { value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { wrong: "is not JSON in UTF-8" };
  }
}

/** The query as the case writes it: one text, or a list when the name is there several times. */
function queryOf(text) {
  const query = {};
  for (const [name, value] of new URLSearchParams(text)) {
    if (!Object.hasOwn(query, name)) query[name] = value;
    else query[name] = [query[name], value].flat();
  }
  return query;
}

const wantedQuery = (query = {}) =>
  Object.fromEntries(
    Object.entries(query).map(([name, v]) => {
      const values = [v].flat().map(String);
      return [name, values.length === 1 ? values[0] : values];
    }),
  );

function headerDifference(name, rule, value, remembered) {
  if (rule.absent === true) return value === undefined ? null : `header ${name} must not be there`;
  if (value === undefined) return `header ${name} is missing`;
  if (typeof rule === "string") return value === rule ? null : `header ${name} is ${show(value)}, not ${show(rule)}`;
  if (rule.same !== undefined) {
    const before = remembered.get(rule.same);
    return value === before ? null : `header ${name} is ${show(value)}, before it was ${show(before)}`;
  }
  if (rule.match !== undefined && !new RegExp(rule.match, "u").test(value)) {
    return `header ${name} is ${show(value)}, which does not match ${rule.match}`;
  }
  if (rule.capture !== undefined) remembered.set(rule.capture, value);
  return null;
}

/** What is wrong with a request whatever the case says. */
function alwaysDifferences({ url, headers, body }, { apiKey, userAgent }) {
  const found = [];
  if (headers.get("authorization") !== `Bearer ${apiKey}`) found.push("header authorization is not Bearer and the key of the case");
  if (!(headers.get("user-agent") ?? "").split(" ").includes(userAgent)) {
    found.push(`header user-agent is ${show(headers.get("user-agent"))}, without ${userAgent}`);
  }
  const type = headers.get("content-type");
  if (body.length > 0 && type !== "application/json") found.push(`header content-type is ${show(type)}, not application/json`);
  if (body.length === 0 && type !== undefined) found.push("header content-type is there without a body");
  if (headers.has("cookie")) found.push("header cookie must not be there");
  let plain = url;
  try {
    plain = decodeURIComponent(url);
  } catch {
    // The path check reports a wrong encoding.
  }
  if (apiKey !== "" && (url.includes(apiKey) || plain.includes(apiKey))) found.push("the key is in the URL");
  return found;
}

/** What is wrong with a request against the one the case lists. */
function listedDifferences({ method, url, headers, body }, want, remembered) {
  const found = [];
  const cut = url.indexOf("?");
  const rawPath = cut === -1 ? url : url.slice(0, cut);
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    found.push(`the path ${rawPath} is not well encoded`);
  }
  if (method !== want.method) found.push(`the method is ${method}, not ${want.method}`);
  if (path !== undefined && path !== want.path) found.push(`the path is ${path}, not ${want.path}`);
  if (want.raw_path !== undefined && rawPath !== want.raw_path) found.push(`the path is sent as ${rawPath}, not ${want.raw_path}`);
  const query = queryOf(cut === -1 ? "" : url.slice(cut + 1));
  if (!isDeepStrictEqual(query, wantedQuery(want.query))) found.push(`the query is ${show(query)}, not ${show(wantedQuery(want.query))}`);

  const rules = want.headers ?? {};
  for (const [name, rule] of Object.entries(rules)) {
    const wrong = headerDifference(name, rule, headers.get(name), remembered);
    if (wrong !== null) found.push(wrong);
  }
  if (rules["idempotency-key"] === undefined && headers.has("idempotency-key")) found.push("header idempotency-key must not be there");

  if (want.json === undefined) {
    if (body.length > 0) found.push(`there is a body, ${show(body.toString("utf8"))}, and there must be none`);
  } else if (body.length === 0) {
    found.push(`there is no body, not ${show(want.json)}`);
  } else {
    const { value, wrong } = parseJson(body);
    if (wrong !== undefined) found.push(`the body ${wrong}`);
    else if (!isDeepStrictEqual(value, want.json)) found.push(`the body is ${show(value)}, not ${show(want.json)}`);
  }
  return found;
}

/** Status, headers and body of an answer of the case. */
function answerOf(respond, fixtures, url) {
  if (respond.redirect === true) return { status: 302, headers: { location: `${url}/__kit/redirected` }, body: "" };
  const { status, headers = {}, fixture, merge, json, problem, text } = respond;
  const send = (type, body) => ({ status, headers: { "content-type": type, ...headers }, body });
  if (fixture !== undefined) return send("application/json", JSON.stringify({ ...fixtures.get(fixture), ...merge }));
  if (json !== undefined) return send("application/json", JSON.stringify(json));
  if (problem !== undefined) return send("application/problem+json", JSON.stringify(problem));
  if (text !== undefined) return send("text/plain; charset=utf-8", text);
  return { status, headers, body: "" };
}

/** One call being played: where it is in the timeline, the clock, and what was wrong so far. */
class Play {
  #timeline;
  #expected;
  #at = 0;
  #slept = 0;
  #remembered = new Map();
  #broken = false;
  findings = [];
  timers = new Set();
  /** Connections of answers that were begun and never finished. */
  open = new Set();

  constructor({ timeline, apiKey, userAgent, nowMs }) {
    this.#timeline = timeline;
    this.#expected = { apiKey, userAgent };
    this.nowMs = nowMs;
  }

  sleep(s) {
    this.#slept += s;
    this.nowMs += s * 1000;
  }

  /** Compares the sleeps since the last request, added up, with what the case has at this place. */
  #settleSleep() {
    const total = this.#slept;
    this.#slept = 0;
    const want = this.#timeline[this.#at]?.sleep_s;
    if (want === undefined) {
      if (total > SLEEP_TOLERANCE_S) this.findings.push(`slept ${total} s ${this.#place()}, where the case has no sleep`);
      return;
    }
    this.#at += 1;
    if (!isSeconds(total, want)) this.findings.push(`slept ${total} s, not ${secondsText(want)} (timeline ${this.#at})`);
  }

  #place() {
    const done = this.#timeline.slice(0, this.#at).filter((e) => e.request !== undefined).length;
    return done === 0 ? "before the first request" : `after request ${done}`;
  }

  /** The answer the case gives to this request, or null when the request is not the one the case has here. */
  request(got) {
    if (this.#broken) return null;
    this.#settleSleep();
    const entry = this.#timeline[this.#at];
    if (entry === undefined) {
      return this.#refuse([`one request too many: ${got.method} ${got.url}`]);
    }
    const wrong = [...listedDifferences(got, entry.request, this.#remembered), ...alwaysDifferences(got, this.#expected)];
    if (wrong.length > 0) return this.#refuse(wrong.map((w) => `request at timeline ${this.#at + 1}: ${w}`));
    this.#at += 1;
    return entry.respond;
  }

  /** Notes a fault that no later request can repair: what follows would only repeat it. */
  #refuse(wrong) {
    this.#broken = true;
    this.findings.push(...wrong);
    return null;
  }

  refuse(why) {
    if (!this.#broken) this.#refuse([why]);
  }

  end() {
    for (const timer of this.timers) clearTimeout(timer);
    for (const socket of this.open) socket.destroy();
    if (!this.#broken) {
      this.#settleSleep();
      for (const [i, entry] of this.#timeline.entries()) {
        if (i < this.#at) continue;
        if (entry.request !== undefined) this.findings.push(`never sent: ${entry.request.method} ${entry.request.path} (timeline ${i + 1})`);
      }
    }
    return this.findings;
  }
}

/**
 * Starts the mock. `fixtures` maps a fixture's name to its value. `play` begins one call and `end` closes it with the
 * list of differences; requests outside of a call are given to the next `end`.
 */
export async function startMock({ fixtures = new Map() } = {}) {
  let current = null;
  let outside = [];
  let url = "";

  // Each answer closes its connection. On a kept one, some HTTP clients send a request again by themselves when the
  // connection drops, and a case could not tell that from a retry of the SDK.
  const send = (response, status, headers, body) => {
    const length = status === 204 ? {} : { "content-length": Buffer.byteLength(body) };
    response.writeHead(status, { ...headers, ...length, connection: "close" });
    response.end(body);
  };
  const sendJson = (response, status, value, type = "application/json") =>
    send(response, status, { "content-type": type }, JSON.stringify(value));
  /** Sends the head of an answer that names a body, then a part of the body and the end, or nothing more. */
  const sendUnfinished = (response, { status, headers }, body, play) => {
    const { socket } = response;
    response.writeHead(status, { ...headers, "content-type": "text/html", "content-length": NAMED_BYTES, connection: "close" });
    if (body === "cut") {
      response.write("<html>", () => socket.destroy());
      return;
    }
    response.flushHeaders();
    play.open.add(socket);
  };
  const mismatch = (response, detail) =>
    sendJson(response, 400, { title: "The request is not the one of the case.", status: 400, code: "kit_mismatch", detail }, "application/problem+json");

  const note = (why) => {
    if (current === null) outside.push(`outside of a call: ${why}`);
    else current.refuse(why);
  };

  function sleep(body, response) {
    const s = parseJson(body).value?.s;
    if (current === null || typeof s !== "number" || !(s >= 0)) {
      const why = current === null ? "a sleep" : `a sleep needs {"s": <seconds>}, not ${show(body.toString("utf8"))}`;
      note(why);
      mismatch(response, why);
      return;
    }
    current.sleep(s);
    sendJson(response, 200, { now_ms: Math.round(current.nowMs) });
  }

  async function handle(request, response) {
    const { method, url: target } = request;
    const body = await readBody(request);
    if (method === "POST" && target === "/__kit/sleep") {
      sleep(body, response);
      return;
    }
    if (target.startsWith("/__kit/")) {
      const why = target === "/__kit/redirected" ? "the redirect was followed" : `the kit has no ${method} ${target}`;
      note(why);
      mismatch(response, why);
      return;
    }
    if (current === null) {
      note(`${method} ${target}`);
      mismatch(response, "no call is being played");
      return;
    }
    const play = current;
    const respond = play.request({ method, url: target, headers: headersOf(request.rawHeaders), body });
    if (respond === null) {
      mismatch(response, play.findings.join("; "));
      return;
    }
    if (respond.drop === true) {
      request.socket.destroy();
      return;
    }
    const { status, headers, body: text } = answerOf(respond, fixtures, url);
    if (respond.redirect === true && respond.body !== undefined) {
      sendUnfinished(response, { status, headers }, respond.body, play);
      return;
    }
    if (respond.delay_ms === undefined) {
      send(response, status, headers, text);
      return;
    }
    play.timers.add(setTimeout(() => send(response, status, headers, text), respond.delay_ms));
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      note(`the request could not be read: ${error.message}`);
      request.socket.destroy();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    /** Begins a call: its timeline, the key it uses, the product token of the SDK, and the time on the clock. */
    play(call) {
      if (current !== null) throw new Error("a call is being played already");
      current = new Play(call);
    },
    /** Ends the call and lists what was wrong, one text each. */
    end() {
      const found = [...outside, ...(current?.end() ?? [])];
      current = null;
      outside = [];
      return found;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
