// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The test helper of the small SDK in fake-sdk.mjs: the same client, with a network and a clock that are not real. It
// shows that the cases of the helper can be kept, and with one fault at a time that they catch it.
import { randomUUID } from "node:crypto";
import { has, Mistake, NetworkError, NOT_SENT, sdk, secretOf, signatureOf } from "./fake-sdk.mjs";

const TIME = "2026-01-01T00:00:00Z";
const ASK_LINES = "approve(), deny(), answer(...), expire() or no_answer()";
const PERSON = { answered_by: { first_name: "Test", last_name: "Person" }, answered_at: TIME, answered_as: "recipient", source: "app" };

const answerWith = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });

export class FakeBeepy {
  #lines = [];
  #failure = null;
  #asks = new Map();
  #posts = new Map();
  #runs = new Map();
  #sent = has("a new fake lists old requests") ? ["/v1/asks", "/v1/posts"].map((path) => ({ method: "POST", path, json: {}, idempotency_key: null })) : [];
  #ids = 0;
  #mistake = null;
  #lastLine = null;
  #clock = {
    nowMs: Date.parse(TIME),
    sleep: async (s) => {
      if (has("a wait takes real time")) await new Promise((done) => setTimeout(done, s * 1000));
      this.#clock.nowMs += s * 1000;
    },
  };
  #client = sdk({
    base_url: has("the client has another address") ? "https://api.beepy.io" : "https://beepy.invalid",
    client: { api_key: "bpy_test_fake" },
    clock: this.#clock,
    retries: [],
    fetch: (url, request) => this.#request(new URL(url), request),
  });

  script(name, args) {
    this.#raiseAgain();
    const isFailure = name === "fail" || name === "no_network";
    if (this.#failure !== null && !has("a line after a failure line is taken"))
      this.#wrong(`${name}() stands after a failure line, which lasts to the end. Put it before.`);
    if (!isFailure) {
      const line = name === "answer" ? { name, answers: args[0] } : { name };
      if (name === "approve" || name === "deny") line.answers = { confirm: name };
      if (name === "deny" && has("deny approves")) line.answers.confirm = "approve";
      if (name === "approve" && has("approve denies")) line.answers.confirm = "deny";
      const waiting = [...this.#asks.values()].find((ask) => ask.line === null);
      if (waiting !== undefined && has("a line goes to an ask that waits")) waiting.line = line;
      else this.#lines.push(line);
      return;
    }
    const [status, code] = args;
    if (name === "fail" && (status < 400 || status > 599) && !has("fail takes any status"))
      this.#wrong(`fail(${status}, ...) needs a status from 400 to 599.`);
    if (name === "fail" && code === "" && !has("fail takes an empty code")) this.#wrong(`fail(${status}, "") needs a code.`);
    this.#failure = { status, code };
  }

  async call(op, args) {
    this.#raiseAgain();
    try {
      return await this.#client[op](args);
    } finally {
      this.#raiseAgain(true);
    }
  }

  read(name) {
    this.#raiseAgain();
    const bodies = (path) => this.#sent.filter((r) => r.path === path || has("a list holds every request")).map((r) => (has("a list shows the title only") ? { title: r.json.title } : r.json));
    return { sent: this.#sent, sent_posts: bodies("/v1/posts"), sent_asks: bodies("/v1/asks") }[name];
  }

  #wrong(text) {
    const named = has("a mistake does not name the fix") ? "Something is wrong with this test." : text;
    this.#mistake ??= has("a mistake is an error of the SDK") ? new NetworkError(named, "") : new Mistake(named);
    throw this.#mistake;
  }

  #raiseAgain(isFirst = false) {
    if (this.#mistake === null) return;
    const mistake = this.#mistake;
    if (isFirst && has("a mistake is raised once")) this.#mistake = null;
    throw mistake;
  }

  #newId() {
    if (!has("every ID is the same") || this.#ids === 0) this.#ids += 1;
    return `00000000-0000-7000-8000-${String(this.#ids).padStart(12, "0")}`;
  }

  async #request(url, { method, headers, body }) {
    if (has("a request leaves the fake")) await fetch(`${process.env.BEEPY_API_URL}${url.pathname}`, { method, headers, body });
    const json = body === undefined ? null : JSON.parse(body);
    const key = headers["idempotency-key"] ?? null;
    const [, , kind, id, action] = url.pathname.split("/").map(decodeURIComponent);
    const isRead = method === "GET";
    const isTryAgain = key !== null && this.#sent.some((r) => r.idempotency_key === key);
    const path = has("a path is shown decoded") ? decodeURIComponent(url.pathname) : url.pathname;
    const entry = { method, path, json, idempotency_key: has("the key is not shown") ? null : key };
    const failure = this.#failureFor(kind, isRead, id);
    const isListed =
      (!isRead || has("reads are listed")) &&
      (!isTryAgain || has("every try is listed")) &&
      (failure === null || !has("a failed call is not listed"));
    if (isListed) this.#sent.push(entry);
    if (failure !== null) {
      if (failure.status === undefined) throw new TypeError("no network");
      const code = has("a failure has a code of its own") ? "test_failure" : failure.code;
      return answerWith(failure.status, { code, title: "A failure of this test.", status: failure.status });
    }
    if (kind === "asks") return this.#ask(method, id, json);
    if (kind === "posts") return this.#post(method, id, action, json);
    if (kind === "runs") return this.#run(method, id, action, json);
    return this.#unknown(method, url.pathname);
  }

  /** The failure that answers this request, or null. */
  #failureFor(kind, isRead, id) {
    if (this.#failure === null) return null;
    if (has("a failure does not wait for the ask lines")) return this.#failure;
    const isOwnRead = kind === "asks" && isRead && (this.#asks.get(id)?.line ?? null) !== null;
    if (this.#lines.length > 0 || (isOwnRead && !has("a failure ends the reads of an ask"))) return null;
    if (kind === "asks" && !isRead && has("a failure lets writes for asks pass")) return null;
    return this.#failure;
  }

  #unknown(method, path) {
    if (has("an unknown request gets an empty answer")) return answerWith(200, { data: [] });
    return this.#wrong(`The fake does not play ${method} ${path}. Use a normal client with base_url at a server of your own.`);
  }

  #post(method, id, action, json) {
    if (id === undefined && method === "POST") {
      const post = { ...(has("what was sent does not come back") ? {} : json), id: this.#newId(), status: "open", created_at: TIME };
      this.#posts.set(post.id, post);
      return answerWith(201, post);
    }
    const post = this.#posts.get(id);
    if (action === "resolve") {
      const change = has("a resolved post stays open") ? {} : { status: "resolved", resolved_at: TIME };
      return this.#changed(method, this.#posts, post, id, change);
    }
    if (method === "DELETE") return post === undefined && has("a write needs a known ID") ? this.#unknown(method, id) : answerWith(has("a write that returns nothing is a 200") ? 200 : 204);
    return post === undefined ? this.#unknown(method, `/v1/posts/${id ?? ""}`) : answerWith(200, post);
  }

  /** Keeps the change, so that a later read shows it. An object the fake does not know has only its ID and the change. */
  #changed(method, known, object, id, change) {
    if (object === undefined && has("a write needs a known ID")) return this.#unknown(method, id);
    const changed = { ...(object ?? { id }), ...change };
    if (object !== undefined && !has("a resolve or an end is only told once")) known.set(object.id, changed);
    return answerWith(200, changed);
  }

  #run(method, id, action, json) {
    if (id === undefined && method === "POST") {
      const run = { ...(has("what was sent does not come back") ? {} : json), id: this.#newId(), status: "running", started_at: TIME };
      this.#runs.set(run.id, run);
      return answerWith(201, run);
    }
    const byKey = has("a run is found by its ID only") ? undefined : [...this.#runs.values()].find((r) => r.run_key === id);
    const run = this.#runs.get(id) ?? byKey;
    if (action === "end") {
      const status = has("every ended run has succeeded") ? "succeeded" : (json.result ?? "succeeded");
      return this.#changed(method, this.#runs, run, id, has("an ended run still runs") ? {} : { status, ended_at: TIME });
    }
    if (method === "PATCH") return run === undefined && has("a write needs a known ID") ? this.#unknown(method, id) : answerWith(202);
    return run === undefined ? this.#unknown(method, `/v1/runs/${id ?? ""}`) : answerWith(200, run);
  }

  #ask(method, id, json) {
    if (id === undefined && method === "POST") {
      const sent = has("what was sent does not come back") ? { questions: json.questions } : json;
      const { details } = sent;
      const shown = details && { ...(has("the fake shows only the lines that were sent") ? {} : NOT_SENT), ...details };
      const ask = { ...sent, details: has("the fake does not know the details") ? undefined : shown, id: this.#newId(), created_at: TIME };
      this.#asks.set(ask.id, { ask, line: this.#lines.shift() ?? null, isCancelled: false });
      return answerWith(201, has("a new ask is answered at once") ? this.#read(ask.id) : { ...ask, status: "pending" });
    }
    if (id === undefined || (!this.#asks.has(id) && method === "GET")) return this.#unknown(method, `/v1/asks/${id ?? ""}`);
    if (method === "DELETE") {
      if (!this.#asks.has(id) && has("a write needs a known ID")) return this.#unknown(method, id);
      const known = this.#asks.get(id) ?? { ask: { id }, line: null };
      this.#asks.set(id, { ...known, isCancelled: !has("a cancelled ask is only told once") });
      return answerWith(200, { ...known.ask, status: "cancelled" });
    }
    return answerWith(200, this.#read(id));
  }

  /** What an ask reads as, by its line of the script. */
  #read(id) {
    const row = this.#asks.get(id);
    const { ask } = row;
    if (row.isCancelled) return { ...ask, status: "cancelled" };
    if (has("the last line is used again")) this.#lastLine = row.line ?? this.#lines[0] ?? this.#lastLine;
    row.line ??= this.#lines.shift() ?? this.#lastLine;
    if (row.line === null) {
      if (has("an ask without a line is approved")) return { ...ask, status: "answered", answer: { answers: { confirm: { options: ["approve"] } }, ...PERSON } };
      if (has("an ask without a line stays open")) return { ...ask, status: "pending", retry_after_s: 30 };
      this.#wrong(`Nobody was told how to answer the ask "${ask.title}". Call ${ASK_LINES} on the fake before your code sends the ask.`);
    }
    if (row.line.name === "no_answer" && has("no answer is an approval")) row.line = { name: "approve" };
    if (row.line.name === "no_answer") return { ...ask, status: has("no answer reads as expired") ? "expired" : "pending", retry_after_s: 30 };
    if (row.line.name === "expire" && !has("an expired ask is answered")) return { ...ask, status: "expired" };
    const answers = this.#answers(ask, row.line.answers ?? { confirm: "approve" });
    return { ...ask, status: "answered", answer: { answers, ...(has("nobody has answered the ask") ? { answered_at: TIME } : PERSON) } };
  }

  #answers(ask, given) {
    const wrong = (why) => (has("an answer need not fit the ask") ? null : this.#wrong(`${why} of the ask "${ask.title}". Use answer(...) with one of its own.`));
    const known = ask.questions.map((q) => q.key);
    for (const key of Object.keys(given)) if (!known.includes(key)) wrong(`answer(...) names "${key}", which is no question`);
    for (const key of known) if (given[key] === undefined) wrong(`answer(...) leaves out "${key}", a question`);
    const read = ({ key, options = [], allow_text: isText }, value) => {
      if (options.some((o) => o.key === value)) return { options: [value] };
      if (isText !== true || has("no question takes a text")) wrong(`answer(...) picks "${value}", which is no option of the question "${key}"`);
      return { text: value };
    };
    return Object.fromEntries(ask.questions.map((q) => [q.key, read(q, given[q.key])]));
  }
}

/** A webhook event with a real signature of this moment. */
export function signedEvent(secret, type, data) {
  const key = has("a bad secret is taken") ? Buffer.from(secret) : secretOf(secret);
  const id = has("every event has the same ID") ? "msg_test" : `msg_${randomUUID()}`;
  const seconds = Math.floor(Date.now() / 1000) - (has("an event is signed for another time") ? 3600 : 0);
  const payload = JSON.stringify({ type, timestamp: new Date(seconds * 1000).toISOString(), data: has("an event without its data") ? {} : data });
  const signature = signatureOf(has("an event is signed with another secret") ? Buffer.from("other") : key, id, seconds, payload);
  const written = has("a signature without its version") ? signature.slice(3) : signature;
  return { payload, headers: { "webhook-id": id, "webhook-timestamp": String(seconds), "webhook-signature": written } };
}
