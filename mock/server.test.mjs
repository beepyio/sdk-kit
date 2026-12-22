// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Sends the mock right and deliberately wrong requests, rule by rule.
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { isSeconds, startMock } from "./server.mjs";

const KEY = "bpy_test_example";
const AGENT = "beepy-sdk-ts/0.0.0";
const GOOD = { authorization: `Bearer ${KEY}`, "user-agent": AGENT };
const JSON_TYPE = { "content-type": "application/json" };

let mock;
before(async () => {
  mock = await startMock({ fixtures: new Map([["post.one", { id: "p1", text: null }]]) });
});
after(() => mock.close());

/** One plain HTTP request, with nothing added but Host and Connection. Null when the connection closed without an answer. */
function send(method, path, { headers = GOOD, body } = {}) {
  return new Promise((resolve, reject) => {
    const length = body === undefined ? {} : { "content-length": Buffer.byteLength(body) };
    const r = httpRequest(`${mock.url}${path}`, { method, headers: { ...headers, ...length }, agent: false }, (answer) => {
      let text = "";
      answer.setEncoding("utf8");
      answer.on("data", (part) => (text += part));
      answer.on("end", () => resolve({ status: answer.statusCode, headers: answer.headers, text }));
    });
    r.on("error", (error) => (error.code === "ECONNRESET" ? resolve(null) : reject(error)));
    r.end(body);
  });
}

const sleep = (s) => send("POST", "/__kit/sleep", { headers: JSON_TYPE, body: JSON.stringify({ s }) });
const play = (timeline) => mock.play({ timeline, apiKey: KEY, userAgent: AGENT, nowMs: 1_000_000 });
const get = (path, more = {}) => ({ request: { method: "GET", path, ...more }, respond: { status: 204 } });
const post = (more = {}) => ({ request: { method: "POST", path: "/v1/posts", json: { title: "a", n: 1 }, ...more }, respond: { status: 204 } });
const BODY = JSON.stringify({ n: 1.0, title: "a" });

/** Plays one request and expects it to be refused with this text. */
async function refused(entry, request, says) {
  play([entry]);
  const answer = await send(...request);
  const found = mock.end();
  assert.equal(answer.status, 400);
  assert.equal(JSON.parse(answer.text).code, "kit_mismatch");
  assert.ok(found.some((text) => says.test(text)), `expected ${says}, got:\n${found.join("\n")}`);
}

test("rule 1: it listens on 127.0.0.1, on a port of its own", async () => {
  assert.match(mock.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const other = await startMock();
  assert.notEqual(other.url, mock.url);
  await other.close();
});

test("rule 1: it plays one call at a time", () => {
  play([]);
  assert.throws(() => play([]), /being played already/);
  assert.deepEqual(mock.end(), []);
});

test("rule 1: a request outside of a call is refused and told at the next end", async () => {
  assert.equal((await send("GET", "/v1/key")).status, 400);
  assert.equal((await sleep(1)).status, 400);
  assert.deepEqual(mock.end(), ["outside of a call: GET /v1/key", "outside of a call: a sleep"]);
});

test("a right conversation has no findings", async () => {
  play([
    get("/v1/posts", { query: { tag: ["b", "a"], limit: 2 } }),
    { sleep_s: 2 },
    post({ headers: { "idempotency-key": { capture: "k", match: "^[0-9a-f]+$" } } }),
    { sleep_s: { min: 1, max: 1.25 } },
    post({ headers: { "idempotency-key": { same: "k" }, "x-none": { absent: true } } }),
  ]);
  const keyed = { headers: { ...GOOD, ...JSON_TYPE, "Idempotency-Key": "abc1" }, body: BODY };
  assert.equal((await send("GET", "/v1/posts?tag=b&limit=2&tag=a")).status, 204);
  await sleep(2);
  assert.equal((await send("POST", "/v1/posts", keyed)).status, 204);
  await sleep(1.1);
  assert.equal((await send("POST", "/v1/posts", keyed)).status, 204);
  assert.deepEqual(mock.end(), []);
});

for (const [what, entry, request, says] of [
  ["another method", get("/v1/key"), ["DELETE", "/v1/key"], /the method is DELETE, not GET/],
  ["another path", get("/v1/key"), ["GET", "/v1/keys"], /the path is \/v1\/keys, not \/v1\/key/],
  ["a path that is not well encoded", get("/v1/runs/a"), ["GET", "/v1/runs/%zz"], /is not well encoded/],
  ["a run key that was not encoded", get("/v1/runs/a/b", { raw_path: "/v1/runs/a%2Fb" }), ["GET", "/v1/runs/a/b"], /sent as \/v1\/runs\/a\/b, not \/v1\/runs\/a%2Fb/],
  ["a query the case does not have", get("/v1/posts"), ["GET", "/v1/posts?limit=25"], /the query is \{"limit":"25"\}, not \{\}/],
  ["a query field too few", get("/v1/posts", { query: { limit: 2, tone: "info" } }), ["GET", "/v1/posts?limit=2"], /the query is/],
  ["a list in another order", get("/v1/posts", { query: { tag: ["a", "b"] } }), ["GET", "/v1/posts?tag=b&tag=a"], /the query is/],
  ["another header", get("/v1/key", { headers: { "x-a": "1" } }), ["GET", "/v1/key", { headers: { ...GOOD, "x-a": "2" } }], /header x-a is "2", not "1"/],
  ["a header that is missing", get("/v1/key", { headers: { "x-a": "1" } }), ["GET", "/v1/key"], /header x-a is missing/],
  ["a header against the pattern", get("/v1/key", { headers: { "x-a": { match: "^\\d$" } } }), ["GET", "/v1/key", { headers: { ...GOOD, "x-a": "b" } }], /does not match/],
  ["a header that must be absent", get("/v1/key", { headers: { "x-a": { absent: true } } }), ["GET", "/v1/key", { headers: { ...GOOD, "x-a": "" } }], /x-a must not be there/],
  ["another body", post(), ["POST", "/v1/posts", { headers: { ...GOOD, ...JSON_TYPE }, body: '{"title":"a","n":2}' }], /the body is .*"n":2/],
  ["a field sent as null", post(), ["POST", "/v1/posts", { headers: { ...GOOD, ...JSON_TYPE }, body: '{"title":"a","n":1,"text":null}' }], /the body is .*"text":null/],
  ["a body that is not JSON", post(), ["POST", "/v1/posts", { headers: { ...GOOD, ...JSON_TYPE }, body: "title=a" }], /the body is not JSON/],
  ["no body", post(), ["POST", "/v1/posts"], /there is no body/],
  ["a body the case does not have", get("/v1/key"), ["GET", "/v1/key", { headers: { ...GOOD, ...JSON_TYPE }, body: "{}" }], /there must be none/],
]) {
  test(`rule 2: it refuses ${what}`, () => refused(entry, request, says));
}

test("rule 2: it refuses requests in another order", async () => {
  play([get("/v1/key"), get("/v1/channels")]);
  assert.equal((await send("GET", "/v1/channels")).status, 400);
  assert.equal((await send("GET", "/v1/key")).status, 400);
  assert.deepEqual(mock.end(), ["request at timeline 1: the path is /v1/channels, not /v1/key"]);
});

test("rule 2: it refuses another idempotency key on the second try", async () => {
  play([post({ headers: { "idempotency-key": { capture: "k" } } }), post({ headers: { "idempotency-key": { same: "k" } } })]);
  const keyed = (key) => ({ headers: { ...GOOD, ...JSON_TYPE, "idempotency-key": key }, body: BODY });
  assert.equal((await send("POST", "/v1/posts", keyed("one"))).status, 204);
  assert.equal((await send("POST", "/v1/posts", keyed("two"))).status, 400);
  assert.match(mock.end()[0], /idempotency-key is "two", before it was "one"/);
});

const typed = (more) => ({ headers: { ...GOOD, ...JSON_TYPE, ...more }, body: BODY });
for (const [what, entry, request, says] of [
  ["a request without a key", get("/v1/key"), ["GET", "/v1/key", { headers: { "user-agent": AGENT } }], /authorization is not Bearer/],
  ["another key", get("/v1/key"), ["GET", "/v1/key", { headers: { ...GOOD, authorization: `Bearer ${KEY}x` } }], /authorization is not Bearer/],
  ["another User-Agent", get("/v1/key"), ["GET", "/v1/key", { headers: { ...GOOD, "user-agent": `${AGENT}1` } }], /user-agent is .*, without beepy-sdk-ts\/0\.0\.0/],
  ["a body of another type", post(), ["POST", "/v1/posts", typed({ "content-type": "text/plain" })], /content-type is "text\/plain"/],
  ["a type without a body", get("/v1/key"), ["GET", "/v1/key", { headers: { ...GOOD, ...JSON_TYPE } }], /content-type is there without a body/],
  ["an idempotency key the case does not list", post(), ["POST", "/v1/posts", typed({ "idempotency-key": "a" })], /idempotency-key must not be there/],
  ["no idempotency key where the case lists one", post({ headers: { "idempotency-key": { capture: "k" } } }), ["POST", "/v1/posts", typed({})], /idempotency-key is missing/],
  ["a cookie", get("/v1/key"), ["GET", "/v1/key", { headers: { ...GOOD, cookie: "a=b" } }], /cookie must not be there/],
  ["the key in the URL", get("/v1/key"), ["GET", `/v1/key?k=${KEY.replace("_", "%5F")}`], /the key is in the URL/],
]) {
  test(`rule 3: it refuses ${what}`, () => refused(entry, request, says));
}

test("rule 4: it refuses one request too many", async () => {
  play([get("/v1/key")]);
  await send("GET", "/v1/key");
  assert.equal((await send("GET", "/v1/key")).status, 400);
  assert.deepEqual(mock.end(), ["one request too many: GET /v1/key"]);
});

test("rule 4: it tells which requests are missing at the end", async () => {
  play([get("/v1/key"), get("/v1/channels")]);
  await send("GET", "/v1/key");
  assert.deepEqual(mock.end(), ["never sent: GET /v1/channels (timeline 2)"]);
});

test("rule 5: a sleep moves the clock and takes no time", async () => {
  play([{ sleep_s: 600 }]);
  const started = performance.now();
  assert.deepEqual(JSON.parse((await sleep(599.5)).text), { now_ms: 1_599_500 });
  assert.deepEqual(JSON.parse((await sleep(0.5)).text), { now_ms: 1_600_000 });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(mock.end(), [], "the two are added up");
});

for (const [what, entries, sleeps, says] of [
  ["too short a sleep", [{ sleep_s: 2 }, get("/v1/key")], [1.99], /slept 1\.99 s, not 2 s/],
  ["a sleep outside its range", [{ sleep_s: { min: 1, max: 1.25 } }, get("/v1/key")], [1.3], /slept 1\.3 s, not 1 to 1\.25 s/],
  ["a sleep the case does not have", [get("/v1/key")], [0.5], /slept 0\.5 s before the first request, where the case has no sleep/],
  ["a sleep that did not happen", [{ sleep_s: 2 }, get("/v1/key")], [], /slept 0 s, not 2 s/],
]) {
  test(`rule 5: it finds ${what}`, async () => {
    play(entries);
    for (const s of sleeps) await sleep(s);
    await send("GET", "/v1/key");
    const found = mock.end();
    assert.equal(found.length, 1);
    assert.match(found[0], says);
  });
}

test("rule 5: it finds a sleep after the last request", async () => {
  play([get("/v1/key")]);
  await send("GET", "/v1/key");
  await sleep(1);
  assert.deepEqual(mock.end(), ["slept 1 s after request 1, where the case has no sleep"]);
});

test("rule 5: it refuses a sleep without seconds", async () => {
  for (const s of ["2", -1, null]) {
    play([]);
    assert.equal((await sleep(s)).status, 400);
    assert.match(mock.end()[0], /a sleep needs/);
  }
});

test("rule 5: a sleep of 0 is none, and 1 ms apart is equal", () => {
  assert.ok(isSeconds(0, 0));
  assert.ok(isSeconds(2.001, 2));
  assert.ok(isSeconds(0.1 + 0.2, 0.3));
  assert.ok(!isSeconds(2.002, 2));
  assert.ok(!isSeconds("2", 2));
});

test("rule 6: only delay_ms takes real time", async () => {
  const late = get("/v1/key");
  late.respond = { status: 204, delay_ms: 120 };
  play([late, get("/v1/key")]);
  const started = performance.now();
  await send("GET", "/v1/key");
  const first = performance.now() - started;
  await send("GET", "/v1/key");
  assert.ok(first >= 115, `took ${first} ms`);
  assert.ok(performance.now() - started - first < 100);
  assert.deepEqual(mock.end(), []);
});

test("answers: a fixture with fields over it, a problem, a text, a dropped connection, a redirect", async () => {
  const answer = (respond) => ({ ...get("/v1/key"), respond });
  play([
    answer({ status: 200, fixture: "post.one", merge: { text: "b" }, headers: { "x-request-id": "r" } }),
    answer({ status: 429, problem: { code: "c", title: "t" } }),
    answer({ status: 502, text: "<html>", headers: { "content-type": "text/html" } }),
    answer({ drop: true }),
    answer({ redirect: true }),
  ]);
  const next = () => send("GET", "/v1/key");
  const first = await next();
  assert.deepEqual([JSON.parse(first.text), first.headers["x-request-id"], first.headers.connection], [{ id: "p1", text: "b" }, "r", "close"]);
  assert.equal((await next()).headers["content-type"], "application/problem+json");
  assert.deepEqual([(await next()).text], ["<html>"]);
  assert.equal(await next(), null);
  const moved = await next();
  assert.deepEqual([moved.status, moved.headers.location], [302, `${mock.url}/__kit/redirected`]);
  assert.deepEqual(mock.end(), []);
});

test("answers: a redirect whose body is cut, and one whose body never comes", async () => {
  const answer = (body) => ({ ...get("/v1/key"), respond: { redirect: true, body } });
  /** The status, how many bytes came, and whether the answer ended by itself; `ms` closes a connection that stays open. */
  const read = (ms) =>
    new Promise((resolve, reject) => {
      const r = httpRequest(`${mock.url}/v1/key`, { headers: GOOD, agent: false }, (a) => {
        let bytes = 0;
        const timer = setTimeout(() => resolve({ status: a.statusCode, length: a.headers["content-length"], bytes, open: true }), ms);
        a.on("data", (part) => (bytes += part.length));
        a.on("error", () => {});
        a.on("close", () => {
          clearTimeout(timer);
          resolve({ status: a.statusCode, length: a.headers["content-length"], bytes, open: false });
        });
      });
      r.on("error", reject);
      r.end();
    });
  play([answer("cut"), answer("never")]);
  assert.deepEqual(await read(2_000), { status: 302, length: "100", bytes: 6, open: false });
  assert.deepEqual(await read(50), { status: 302, length: "100", bytes: 0, open: true });
  assert.deepEqual(mock.end(), []);
});

test("it finds a redirect that was followed", async () => {
  play([]);
  assert.equal((await send("GET", "/__kit/redirected")).status, 400);
  assert.deepEqual(mock.end(), ["the redirect was followed"]);
});
