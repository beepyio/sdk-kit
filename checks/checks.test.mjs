// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Breaks a loaded kit in one place at a time and expects the checks to say so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coverage } from "./coverage.mjs";
import { lint } from "./lint.mjs";
import { fixtureNames, loadKit } from "./lib/kit.mjs";

const loaded = loadKit();

/** A copy that a test may change; the contract is shared and only replaced, never changed. */
function kitWith(change) {
  const { contract, ...files } = loaded;
  const kit = { ...structuredClone(files), contract };
  change(kit);
  return kit;
}

const op = (kit, name) => kit.interface.ops.find((o) => o.op === name);
const type = (kit, name) => [...kit.models.returned, ...kit.models.request.types].find((t) => t.name === name);
const caseOf = (kit, id) => kit.cases.find((c) => c.data.id === id).data;
const RETRY = "retry.429-rate-limited-retry-after";
const linesOf = (kit, id) => (caseOf(kit, id).steps?.[0] ?? caseOf(kit, id)).call.args.steps;

test("the kit as it is has nothing wrong", () => assert.deepEqual(lint(loaded), []));

test("a case may name the next release, which comes after it", () => {
  const kit = kitWith((k) => {
    k.version = "1.4.2";
    caseOf(k, RETRY).since = "1.5.0";
  });
  assert.deepEqual(lint(kit).filter((text) => /since/.test(text)), []);
});

for (const [what, change, says] of [
  ["a contract edited by hand", (k) => (k.contractSha256 = "0"), /sha256 is not the contract file's/],
  ["an operation at another path", (k) => (op(k, "posts.get").operations[0].path = "/v1/post/{post_id}"), /no getPost at GET \/v1\/post/],
  ["a language without a name", (k) => delete op(k, "runs.end").names.rust, /runs\.end: has no name for rust/],
  ["a wrong return type", (k) => (op(k, "asks.cancel").returns.type = "Run"), /asks\.cancel: returns Run, the contract gives Ask/],
  ["an option the contract does not know", (k) => op(k, "posts.resolve").options.push("idempotency_key"), /posts\.resolve: idempotency_key/],
  ["a body field that is silently missing", (k) => (op(k, "posts.create").not_offered = []), /posts\.create: body: missing connection_id/],
  ["a type without one of its fields", (k) => type(k, "Ask").fields.pop(), /Ask \(Ask\): missing retry_after_s/],
  ["a field said to be always there", (k) => (type(k, "Post").fields[1].optional = false), /Post\.channel_id: optional is false/],
  ["a number whose zero would be lost in Go", (k) => delete type(k, "RunUpdate").fields.at(-1).go_type, /RunUpdate\.progress: go_type/],
  ["a Go name against the rule", (k) => (type(k, "Post").fields[0].go = "Id"), /Post\.id: go is Id, the rule gives ID/],
  ["a Rust keyword", (k) => (type(k, "Sender").fields[0].rust = "type"), /Sender\.type: rust is type, the rule gives type_/],
  ["an object nobody named", (k) => (k.models.returned = k.models.returned.filter((t) => t.name !== "KeyApp")), /KeyInfo\.app has no type name/],
  ["a list with a value too few", (k) => k.models.lists[0].values.pop(), /list Priority: missing urgent/],
  ["one name for two things", (k) => (k.models.ours[0].name = "Post"), /same name twice: Post/],
  ["a Go initialism in small letters", (k) => (k.models.ours[1].fields[2].go = "Json"), /RawResponse\.json: go is Json, the rule gives JSON/],
  ["a Go constant against the rule", (k) => (k.models.lists.find((l) => l.name === "ChannelType").values[0].go = "ChannelTypeApi"), /ChannelTypeApi for "api"/],
  ["a sent and returned type that does not say how Go reads it", (k) => delete type(k, "AskOption").go_optional, /AskOption: go_optional is undefined, it is sent too/],
  ["a returned type with plain values in Go", (k) => (type(k, "Post").go_optional = "plain"), /Post: go_optional is plain, it is never sent/],
  ["a page without its written form", (k) => delete type(k, "Page").written, /Page: does not say how it is written/],
  ["a raw call without its Rust type", (k) => delete type(k, "RawRequest").fields[0].types.rust, /RawRequest\.query in models\.json: has no name for rust/],
  ["a package without an import", (k) => delete k.interface.packages.go.import, /packages: go needs a package and an import/],
  ["a client option without a name", (k) => delete k.interface.client.options[2].rust, /client\.options timeout: has no name for rust/],
  ["a client option nobody defined", (k) => k.interface.client.options.splice(3, 1), /a case may set max_tries, which is no option/],
  ["a resource under another Go type", (k) => (k.interface.client.resources[0].go_type = "KeysService"), /resources key: go must be Key of type KeyService/],
  ["a resource under another Rust type", (k) => (k.interface.client.resources[1].rust_type = "beepy::Posts"), /rust_type must be beepy::resources::Posts/],
  ["an error without a name", (k) => delete k.interface.errors.types.at(-1).php, /errors webhook: has no name for php/],
  ["an error field that is missing", (k) => k.interface.errors.types[0].fields.pop(), /errors api: has no field retry_after_s/],
  ["a webhook reason too few", (k) => k.interface.errors.types.at(-1).fields[0].values.pop(), /errors webhook\.reason: its values/],
  ["a webhook tolerance without a Go name", (k) => delete op(k, "webhook.verify").constructor[1].names.go, /tolerance: has no name for go/],
  ["an option type without a name", (k) => delete k.interface.option_types.go.webhook, /option_types: go has no name for webhook/],
  ["a builder that is not at the crate's root", (k) => (k.interface.option_types.rust.client_builder = "beepy::client::Builder"), /is not a type at the root of beepy/],
  ["an option type named like another type", (k) => (k.interface.option_types.go.call = "Ask"), /same name twice: Ask/],
  ["a Go option named like a type", (k) => (k.interface.errors.types[0].go = "*beepy.Problem"), /same name twice: Problem/],
  ["a Laravel message without a method", (k) => k.interface.laravel.classes[3].methods.shift(), /BeepyMessage has no text\(\) for text/],
  ["a case with an unknown field", (k) => (caseOf(k, RETRY).note = "x"), /\/note is not allowed here/],
  ["a case in the wrong file", (k) => (caseOf(k, RETRY).id = "retry.other"), /the id asks for cases\/retry\/retry\.other\.json/],
  ["a case for an op that does not exist", (k) => (caseOf(k, RETRY).call.op = "posts.make"), /"posts\.make", which is not in interface\.json/],
  ["a case newer than the kit", (k) => (caseOf(k, RETRY).since = "9.0.0"), /since 9\.0\.0 is newer/],
  ["a case newer than the next release", (k) => ((k.version = "1.4.2"), (caseOf(k, RETRY).since = "1.5.1")), /retry-after\.json: since 1\.5\.1 is newer/],
  ["two cases with one id", (k) => k.cases.push(structuredClone(k.cases[0])), /is also in/],
  ["a body field the SDKs do not offer", (k) => (caseOf(k, RETRY).call.args.body.connection_id = "x"), /does not offer the field "connection_id"/],
  ["a call without its required field", (k) => delete caseOf(k, RETRY).call.args.body.title, /posts\.create needs the field "title"/],
  ["approved with only half of its arguments", (k) => (caseOf(k, RETRY).call = { op: "approved", args: { ask: {}, option: "go" } }), /question and option, or neither/],
  ["approved_for without the command", (k) => (caseOf(k, RETRY).call = { op: "approved_for", args: { ask: {} } }), /approved_for needs "runs"/],
  ["approved_for with an ask and a result", (k) => (caseOf(k, RETRY).call = { op: "approved_for", args: { ask: {}, result: {}, runs: "x" } }), /approved_for needs either ask or result/],
  ["a raw call without a path", (k) => (caseOf(k, RETRY).call = { op: "request", args: { method: "GET" } }), /request needs "path"/],
  ["a request the op never sends", (k) => (caseOf(k, RETRY).timeline[0].request.path = "/v1/asks"), /never sends POST \/v1\/asks/],
  ["a header compared with nothing", (k) => delete caseOf(k, RETRY).timeline[0].request.headers, /"key1" was not captured before/],
  ["real time outside of the time-out case", (k) => (caseOf(k, RETRY).timeline[0].respond.delay_ms = 5), /only retry\.timeout may take real time/],
  ["two bodies in one answer", (k) => (caseOf(k, RETRY).timeline[0].respond.text = "x"), /respond/],
  ["a fixture that does not exist", (k) => (caseOf(k, RETRY).expect.result.fixture = "post.none"), /post\.none\.json is used by a case and does not exist/],
  ["a fixture nobody uses", (k) => k.fixtures.push({ ...k.fixtures[0], name: "ask.old", path: "fixtures/ask.old.json" }), /ask\.old\.json: no case uses it/],
  ["a fixture the contract does not allow", (k) => (k.fixtures.find((f) => f.name === "ask.pending").data.status = "waiting"), /"waiting" is not one of pending/],
  ["a value Go cannot tell from a missing one", (k) => (k.fixtures.find((f) => f.name === "ask.pending").data.questions[0].multi = false), /ask\.pending\.json: questions\.multi is false, which Go reads/],
  ["the same in the arguments of a call", (k) => (caseOf(k, "asks.create").steps[0].call.args.body.questions[0].options[1].recommended = false), /options\.recommended is false/],
  ["an empty line in the details of a new ask", (k) => (caseOf(k, "asks.create.details").steps[1].call.args.body.details.where = ""), /details\.where is "", which Go reads/],
  ["a new ask with another return type", (k) => (op(k, "asks.create").returns.type = "Run"), /asks\.create: returns Run, the contract gives Ask/],
  ["a details error without a name", (k) => delete k.interface.errors.types[1].go, /errors details: has no name for go/],
  ["an async client without a name", (k) => delete k.interface.client.async.python.type, /client\.async: python has no type/],
  ["a line of the script without a name", (k) => delete k.interface.testing.script[0].go, /testing\.approve: go is undefined, the rule gives Approve/],
  ["a name of the helper against the rule", (k) => (k.interface.testing.script[4].php = "no_answer()"), /testing\.no_answer: php is no_answer\(\), the rule gives noAnswer/],
  ["a helper that cannot be made in a language", (k) => delete k.interface.testing.fake.make.rust, /testing\.fake\.make: has no name for rust/],
  ["a helper without its async client", (k) => delete k.interface.testing.fake.async_client, /testing\.fake\.async_client: has no name for python/],
  ["a field of a sent request against the rule", (k) => (k.interface.testing.types[0].fields[2].go = "Json"), /SentRequest\.json: go is Json, the rule gives JSON/],
  ["a line that no case may write", (k) => k.interface.testing.script.pop(), /testing\.script: not the lines a case may write/],
  ["a list that no case may read", (k) => k.interface.testing.reads.pop(), /testing\.reads: not what a case may read/],
  ["a check of the facade that is missing", (k) => k.interface.laravel.testing.methods.pop(), /laravel\.testing: not the methods/],
  ["a check of the facade under another name", (k) => (k.interface.laravel.testing.methods[1].forms = { "Beepy::assertSent()": "x" }), /assertPostSent has no form/],
  ["a line on the fake that is none", (k) => linesOf(k, "testing.deny").push({ script: "shrug" }), /"shrug" is not one of/],
  ["a script line with a wrong argument", (k) => (linesOf(k, "testing.deny")[0].args = { code: "x" }), /line 1: deny takes nothing/],
  ["a failure line without its code", (k) => delete linesOf(k, "testing.fail")[0].args.code, /line 1: fail takes status, code/],
  ["a line that refers to a later one", (k) => (linesOf(k, "testing.deny")[2].args.result.result_of = 3), /step 3 refers to 3, which is no earlier step/],
  ["a reference that says too much", (k) => (linesOf(k, "testing.deny")[2].args.result.name = "x"), /is no reference/],
  ["a call on the fake the client does not have", (k) => (linesOf(k, "testing.deny")[1].op = "webhook.verify"), /line 2: the client has no webhook\.verify/],
  ["a call on the fake without its required field", (k) => delete linesOf(k, "testing.deny")[1].args.body.title, /line 2: asks\.create_and_wait needs the field "title"/],
  ["a call on the fake that ops does not name", (k) => caseOf(k, "testing.deny").ops.shift(), /ops is not the list of the ops it calls/],
  ["a mistake that names nothing", (k) => (linesOf(k, "testing.unknown-call")[0].expect.error.names = ["shrug"]), /"shrug" is no name of the helper/],
  ["a signed event without its data", (k) => delete caseOf(k, "testing.signed-event").steps[0].call.args.data, /testing\.signed_event needs "data"/],
  ["a webhook check in a case", (k) => (caseOf(k, "testing.signed-event").steps[1].call.args.payload = "{}"), /belong in webhook\/vectors\.json/],
  ["a webhook vector without a clock", (k) => delete k.vectors.vectors[0].now, /has no "now"/],
]) {
  test(`lint finds ${what}`, () => {
    const found = lint(kitWith(change));
    assert.ok(found.some((text) => says.test(text)), `expected ${says}, got:\n${found.join("\n")}`);
  });
}

/** A value with every property the contract gives a schema. */
function sample(schema) {
  const s = loaded.contract.onlyForm(schema);
  if (s === undefined) return "any";
  const object = loaded.contract.object(s);
  if (object !== undefined) return Object.fromEntries(Object.entries(object.properties).map(([k, v]) => [k, sample(v)]));
  if (s.enum !== undefined) return s.enum[0];
  const kind = [s.type].flat().find((t) => t !== "null");
  if (kind === "array") return [sample(s.items)];
  if (kind === "object") return typeof s.additionalProperties === "object" ? { confirm: sample(s.additionalProperties) } : {};
  return { string: "text", integer: 1, boolean: true }[kind];
}

/** A kit that has everything: made-up cases, fixtures and events, only as deep as the coverage check looks. */
function completeKit(change = () => {}) {
  return kitWith((kit) => {
    const full = kit.models.returned.filter((t) => t.full_fixture !== undefined);
    kit.fixtures = full.map((t) => ({ name: t.full_fixture, data: sample(kit.contract.schemaAt([t.contract].flat()[0])) }));
    const ops = kit.interface.ops.map((o) => o.op).filter((o) => o !== "webhook.verify");
    const steps = full.map((t) => ({ expect: { result: { fixture: t.full_fixture } } }));
    kit.cases = [{ data: { id: "models.round-trip", ops, steps } }];
    kit.vectors = { vectors: kit.contract.eventTypes.map((t) => ({ payload: JSON.stringify({ type: t }) })) };
    change(kit);
  });
}

const failing = (kit) => coverage(kit).filter((r) => r.missing.length > 0);

test("coverage: a complete kit passes all five lines", () => assert.deepEqual(failing(completeKit()), []));

const withSchemas = (kit, change) => {
  const schemas = structuredClone(kit.contract.schemas);
  change(schemas);
  kit.contract = {
    ...kit.contract,
    schemas,
    schemaAt: (place) => schemas[place] ?? loaded.contract.schemaAt(place),
  };
};

for (const [line, what, change, says] of [
  [1, "an operation nobody decided on", (k) => k.leftOut.pop(), /exchangeCliCode is neither built nor left out/],
  [1, "an operation in both files", (k) => k.leftOut.push({ operationId: "getPost", reason: "x" }), /getPost is built and left out/],
  [1, "a reason left empty", (k) => (k.leftOut[0].reason = " "), /getPostBody has no reason/],
  [2, "an op without a case", (k) => k.cases[0].data.ops.splice(0, 1), /key\.get has no case/],
  [2, "a case for an op that does not exist", (k) => k.cases[0].data.ops.push("posts.make"), /"posts\.make", which does not exist/],
  [2, "an op that only a case of the test helper calls", (k) => {
    k.cases[0].data.ops = k.cases[0].data.ops.filter((o) => o !== "posts.create");
    k.cases.push({ data: { id: "testing.approve", ops: ["posts.create", "testing.fake"] } });
  }, /posts\.create has no case/],
  [2, "no webhook vectors", (k) => (k.vectors.vectors = []), /webhook\.verify has no case/],
  [3, "a full fixture that is missing", (k) => k.fixtures.shift(), /Post has no fixtures\/post\.full\.json/],
  [3, "a property missing deep inside", (k) => delete k.fixtures.find((f) => f.name === "ask.full").data.answer.answers.confirm.text, /answer\.answers\.\*\.text/],
  [3, "a property that is only null", (k) => (k.fixtures[0].data.text = null), /post\.full\.json has no value for text/],
  [3, "a full fixture the round trip skips", (k) => k.cases[0].data.steps.pop(), /does not read post-page\.full/],
  [4, "an event type nobody shows", (k) => k.vectors.vectors.shift(), /event post\.confirmed is in no vector/],
  [4, "a retry code the contract dropped", (k) => withSchemas(k, (s) => s.ErrorCode.enum.splice(s.ErrorCode.enum.indexOf("rate_limited"), 1)), /no error code rate_limited/],
  [5, "a property named extra", (k) => withSchemas(k, (s) => (s.Channel.properties.extra = { type: "string" })), /Channel has a property named "extra"/],
]) {
  test(`coverage line ${line} finds ${what}`, () => {
    const result = coverage(completeKit(change)).find((r) => r.line === line);
    assert.ok(result.missing.some((text) => says.test(text)), `expected ${says}, got:\n${result.missing.join("\n")}`);
  });
}

test("fixture names are found at any depth", () => {
  assert.deepEqual(fixtureNames({ a: [{ fixture: "x.y" }, { b: { fixture: "z.w" } }] }), ["x.y", "z.w"]);
});
