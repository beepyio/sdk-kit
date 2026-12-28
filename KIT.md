# The Beepy SDK kit

Test material that makes every Beepy SDK behave the same. It is never a dependency of a published package.

The kit plays the API: it starts a small mock server, tells your SDK which call to make, watches every request, and compares the
result. Your repository adds one small program, the **driver**, that passes calls to your SDK and writes back what it returned.
The driver judges nothing. This page is all you need to write one.

- [What is in the kit](#what-is-in-the-kit)
- [Names](#names)
- [The driver](#the-driver)
- [Arguments of each op](#arguments-of-each-op)
- [Writing the answer](#writing-the-answer)
- [An ask with details](#an-ask-with-details)
- [The test helper](#the-test-helper)
- [Sleep and clock](#sleep-and-clock)
- [What the mock checks](#what-the-mock-checks)
- [Reading a case](#reading-a-case)
- [What the kit cannot see](#what-the-kit-cannot-see)
- [Running it](#running-it)
- [The live check](#the-live-check)
- [Before you say it works](#before-you-say-it-works)

## What is in the kit

| Path | What |
|---|---|
| `contract/public.v1.yaml` | a copy of the published API contract; `SOURCE.json` says where it was read |
| `interface/interface.json` | the packages, the client, its options, the errors; every op: its operation in the contract, arguments, return type, and its name in each language |
| `interface/models.json` | every type and field, the named lists of values, the two reserved names |
| `interface/left-out.json` | the operations no SDK has a method for, with the reason |
| `cases/<area>/<id>.json` | one behaviour case per file |
| `fixtures/<schema>.<state>.json` | whole API answers used by the cases |
| `webhook/vectors.json` | signed webhook messages, good and bad |
| `mock/`, `runner/` | the mock API and the program that plays the cases |
| `drivers/typescript/` | the driver of `@beepyio/sdk`, a complete example, and the list of cases that SDK does not pass |
| `checks/` | checks of the kit itself |
| `templates/`, `checklists/` | the files every SDK repository copies, and the lists for a new SDK, a new contract and a release |
| `tools/` | the packer of a release, the taker of a new contract, the state of all releases |

## Names

An **op** is the kit's name for one method: `posts.create`, `asks.wait_for_answer`, `webhook.verify`. `interface.json` gives each
op its public name in every language. `access` is the way to the method, `signature` the way it is written:

```json
{ "python": { "access": ["posts", "create"], "signature": "posts.create(…)" } }
```

- **Python and PHP:** the driver finds the method through `access` (`getattr` twice; in PHP the first step is a method call,
  `$beepy->posts()->create(…)`). So a wrong name in the SDK fails by itself. Never write the names into the driver. The runner
  starts the driver with `BEEPY_KIT_DIR` set to the kit's folder; read `interface/interface.json` there.
- **Go and Rust:** the driver has one line per op, and compiles only if the names exist.
- `approved` and `approved_for` are methods of the returned `Ask` and `WaitResult`. `webhook.verify` is a method of `Webhook`, which is made with a
  secret and no API key.

`interface.json` also holds the names around the ops:

| Part | What |
|---|---|
| `packages` | the package, and the line that imports it |
| `client` | the client's type, how to make one, `from_env`, the resources (with their Go and Rust types), every option with its default; `async` is Python's second client, `AsyncBeepy` |
| `testing` | the test helper: where it is, how to make a fake, the lines of its script, what it lists, the signed event ([below](#the-test-helper)) |
| `options` | the options of one call |
| `option_types` | the types of those options in Go, and of the client's builder in Rust |
| `errors` | the base, and for each `type` of the table in [Writing the answer](#writing-the-answer) the error of your language and its fields |
| `laravel` | the names of the Laravel package; `testing` has `Beepy::fake()` and the three checks of the facade. The kit has no driver for it |

An option or error that is `null` for a language does not exist there. A field has the API's name in Python, PHP and Rust, unless the
row names another (`errorCode` in PHP, `type_` in Rust).

In `models.json`, `languages` says how each language writes a type. Where a type or field says more, that wins:

- `go_type`, `types`: the exact type of this field in that language.
- `go_optional`: the type is sent and returned. `plain` = a missing value reads as `""` or `false` in Go, `pointer` = as `nil`.
- `written`: how a page is written, `Page[Post]` in Go and `Page<Post>` in Rust.

A name that is not in `interface/` does not exist. A new one is added here first, never in an SDK.

## The driver

A program that reads one JSON object per line on standard input and writes one JSON object per line on standard output.

- Answer every line with exactly one line, in order, and flush after each.
- Write nothing else to standard output. Use standard error for anything you want to see.
- When standard input closes, exit with code 0.
- Never stop because a call failed: a failed call is an answer too.
- Answer within 10 seconds, and the two ops of [the test helper](#the-test-helper) within 2. Only `hello` may take longer, up to 5 minutes, because `go run` and `cargo run` compile first.

A driver that ends, is too slow or writes something else fails the case and is started again; after three times the run gives up.
The runner sets `BEEPY_API_KEY` and `BEEPY_API_URL` to made-up values: a client made with a key and an address must not read them.

**First line, `hello`.** Answer with the SDK's name and version, as they are in its `User-Agent` (`beepy-sdk-<sdk>/<version>`: `ts`,
`python`, `php`, `go`, `rust`), the protocol version, and every op the driver can call:

```json
{ "cmd": "hello" }
```
```json
{ "sdk": "python", "version": "0.1.0", "protocol": 1, "ops": ["key.get", "key.revoke", "posts.create"] }
```

**Then one `call` per line:**

```json
{
  "cmd": "call",
  "id": "retry.429-rate-limited-retry-after",
  "base_url": "http://127.0.0.1:50123",
  "kit_url": "http://127.0.0.1:50123",
  "client": { "api_key": "<the case's key>" },
  "now_ms": 1796271790000,
  "op": "posts.create",
  "args": { "body": { "title": "Deploy finished" } }
}
```

| Field | Meaning |
|---|---|
| `id` | give it back unchanged in the answer |
| `base_url` | the API address for the client. In a case about bad addresses it is the bad one |
| `kit_url` | where the driver's sleep goes ([below](#sleep-and-clock)); never given to the SDK |
| `client` | client options. `api_key` is always there. `timeout_s` (seconds), `max_tries`, `user_agent` only when the case sets them, also as `0`; an option that is not there is not passed, so the SDK's own default applies |
| `now_ms` | the time on the clock when the call starts, Unix milliseconds |
| `op`, `args` | the method and its arguments |

For each call:

1. Make a **new client** with `api_key`, `base_url`, the options given, the kit's sleep and clock, and an `on_retry` that notes what
   it hears: the error, the wait, and the number of the next try. An error while making the client is the answer of the call.
2. Call the one method that `op` names, once.
3. Write the answer.

An op the driver does not know → `{"id": …, "ok": false, "error": {"type": "driver", "message": "…"}}`. The same for a fault in the
driver itself. An answer of this type always fails the case.

## Arguments of each op

`args` uses the API's names. `arguments` and `options` of the op in `interface.json` say which can be there:

| In `args` | What to do with it |
|---|---|
| `post_id`, `ask_id`, `run`, `channel_id` | the first argument of the method |
| `body` | the fields of the request. Python: keyword arguments. PHP: one array. Go and Rust: the struct in `type` |
| `query` | the filters of a list, in the same way. Not there: call without filters (Go: `nil`) |
| `idempotency_key` | the per-call option. Not there: do not pass one; the SDK makes its own |
| `timeout_s` | the time limit of a whole wait, in seconds |

Pass on only what is there. A field that is missing in `args` must not reach the SDK as empty text, `0` or `null`. A `0` that is there
must reach it (`progress: 0`): in Go those fields are pointers, marked `go_type` in `models.json`. In Go and Rust, let an argument the
struct does not have be a `driver` error, never dropped in silence.
A value may be one the SDK has no name for, like the priority `critical`: pass it as an open value.

Four ops have arguments of their own, and so have the two of [the test helper](#the-test-helper):

| Op | `args` |
|---|---|
| `request` | `method`, `path`, and when given `query`, `json`, `idempotency_key` |
| `approved` | `ask` (an ask as the API sends it) **or** `result` (`{"ask": …, "end": …}`), and `question` with `option`, always both or neither. Read the ask with the reader the SDK uses for API answers (it is not public; the driver may reach it), put it in a `WaitResult` for `result`, then call its method. Neither given: call it without arguments, so the SDK's own defaults are tested. No request is made |
| `approved_for` | as `approved`, and `runs` and `where`: what is about to start. No `where` in `args`: call it without one (Go: `""`). No request is made |
| `webhook.verify` | `secret`, `tolerance_s`, `headers` (hand the names over exactly as written, in whatever case; do not tidy them), `payload` (text; its UTF-8 bytes are the raw body). `now_ms` is the receiver's clock. An error while making the `Webhook` is the answer of the call. No request is made |

## Writing the answer

**The call returned:**

```json
{
  "id": "retry.429-rate-limited-retry-after",
  "ok": true,
  "result": { "id": "0193f0a9-2222-7aaa-8bbb-000000000001", "title": "Deploy finished" },
  "replayed": false,
  "extra_keys": [],
  "retries": [{ "type": "api", "status": 429, "code": "rate_limited", "wait_s": 2, "next_try": 2 }]
}
```

(`result` is shortened here. Write every field the object has.)

- **`result`** is the returned object written back with the **API's names**: `channel_id`, not `ChannelID`; `type`, not `type_`. Write
  each typed field from the object, never from the raw answer: that is how the kit sees that a field was read. Where an object has an
  `extra`, put its entries back beside the object's own fields. A field without a value is `null` or left out; the two are equal.
  `false`, `0`, `""`, `[]` and `{}` are values: write them (in Go, no `omitempty` here). One exception, in Go only: an optional field of
  a type marked `"go_optional": "plain"` (`AskQuestion`, `AskOption`) that is `""` or `false` is left out, because the type cannot tell
  it from a missing one. No case has such a value there.

| The method returns | `result` |
|---|---|
| an object | the object |
| a page | `{"data": […], "next_cursor": …}` |
| `WaitResult` | `{"ask": …, "end": …}` |
| `RawResponse` | `{"status": …, "headers": {…}, "json": …}`; the driver writes the header names in lower case. A 2xx with an empty body has `json` none; a 2xx that is not JSON is an `api` error with the code `http_<status>` |
| `WebhookEvent` | `{"id": …, "type": …, "timestamp": …, "data": …, "ask": …, "run": …}` |
| yes or no (`approved`) | `true` or `false` |
| nothing | `null` |

- **`replayed`** is the object's own `replayed`, which is not part of `result`. Leave it out when the type has none. It tells of an
  earlier call, not of the SDK's own second try: the header counts only when the case gives an `idempotency_key`, and a started run
  that comes back with `200` is a replayed one with any key.
- **`extra_keys`** lists the names in the returned object's own `extra`, in any order (`WaitResult`: those of its ask; a page: those of the
  page, not of its items), else `[]`. The kit
  expects `[]` unless the case says otherwise. So a field the contract has and the SDK does not know turns the run red.
- **`retries`** lists what `on_retry` heard, in order, else `[]`: the error's `type`, with `status` and `code` (`api`) or `reason`
  (`network`); `wait_s`, the wait in seconds; `next_try`, the number of the next try. The kit expects `[]` unless the case says
  otherwise.

**The call failed:** the same line with `"ok": false` and `error` in place of `result` and `replayed`. `extra_keys` is then about the
`problem`, or the `ask` of a `details` error.

```json
{
  "id": "retry.wait-over-10",
  "ok": false,
  "error": {
    "type": "api",
    "message": "rate_limited",
    "status": 429,
    "code": "rate_limited",
    "problem": { "code": "rate_limited", "title": "Too many requests.", "status": 429 },
    "request_id": "req_a1",
    "retry_after_s": 11
  },
  "extra_keys": [],
  "retries": []
}
```

| `type` | When | Other fields |
|---|---|---|
| `api` | the API answered with an error | `status`, `code`, `problem` (written back like a result, or `null`), `request_id`, `retry_after_s` |
| `details` | the ask was made but does not show the details that were sent ([below](#an-ask-with-details)) | `status`, `code`, `request_id`, `ask` (written back like a result) |
| `network` | no HTTP answer | `url`, `reason` (`timeout`, `redirect`, or the platform's text) |
| `config` | a bad option or argument, before any request | |
| `webhook` | the signature check failed | `reason` |
| `driver` | the driver could not do its work | |

Every error has `message`: the error's text, as a user would see it; for `api` and `details` it is the `code`. **The API key must be nowhere in an
answer**, also not a part of a key that was refused. The runner looks for it.

## An ask with details

`details` show a person exactly what a yes starts. Three rules keep a yes from counting for anything else:

- **Before the request:** `about`, `where`, `changes` and `checks` are refused with a `config` error when the API would change them. It takes
  out characters nobody sees and spaces at the ends. `runs` is not looked at: the API stores it as sent or refuses it.
- **After creating:** every line that came back must equal what was sent, letter for letter, without Unicode normalization. A line that was
  not sent comes back as `null`, `false` or `0`; `replaces` may change its case; a line the SDK does not know is passed over. Anything
  else, no details included, is a `details` error with the code `details_not_shown`.
- **`approved_for`** is true only when `approved` is, the ask has no `changed`, and `runs` and `where` are exactly those of its `details`.

Before a `details` error the SDK cancels the ask when it is still `pending`: three tries as always, whatever `max_tries` says, not told to
`on_retry`, and at most 10 s in all. The error's `ask` is the ask after the cancel. When the cancel is too late (`409`), it is the ask in the
problem, if that has the same ID. When the cancel fails in another way, it is the ask as it was made.
An ask that is not the one that was sent (another title or other keys) stays an `api` error and is never canceled.

The API takes out of a line: `\p{Cc}`, `\p{Cf}`, `\p{Zl}`, `\p{Zp}`, U+034F, U+115F, U+1160, U+17B4, U+17B5, U+180B to U+180F, U+2065, U+2800, U+3164,
U+FFA0, U+FFF0 to U+FFF8, U+E0000 to U+E0FFF, and U+FE00 to U+FE0F unless a symbol (`\p{So}`) stands right before it.

## The test helper

Every SDK brings a fake for its users' own tests: the SDK's normal client, with a network and a clock that are not real. Two ops test
it. In both, `client`, `base_url`, `kit_url` and `now_ms` of the call are not used: the fake brings its own.

**`testing.fake`** is a whole test on **one** new fake. `args.steps` is a list of lines; do them in order:

```json
{
  "steps": [
    { "script": "approve" },
    {
      "op": "asks.create",
      "args": {
        "body": {
          "title": "Ship v2.4.1?",
          "questions": [
            { "key": "confirm", "options": [{ "key": "approve", "label": "Approve" }, { "key": "deny", "label": "Deny" }] }
          ]
        }
      }
    },
    { "op": "asks.get", "args": { "ask_id": { "result_of": 2, "field": "id" } } },
    { "op": "approved", "args": { "ask": { "result_of": 3 } } },
    { "read": "sent" }
  ]
}
```

| Line | What to do |
|---|---|
| `script` | call this method of the fake (`testing.script` in `interface.json`). `args` is there for `answer` (`answers`) and `fail` (`status`, `code`) |
| `op`, `args` | make this call with the fake's client, as [above](#arguments-of-each-op). `approved` needs no client |
| `read` | read this list of the fake: `sent`, `sent_posts` or `sent_asks` |

`{"result_of": 2, "field": "id"}` as a value in `args` stands for what line 2 returned: take the `result` you wrote for that line, and
from it the `field` (`ask.id` is the field `id` of the field `ask`; no `field`: the whole). When there is nothing, answer the line with a
`driver` error; the runner knows why.

`result` is a list with one outcome per line, each in the form of an answer without `id` and `retries`:

```json
{
  "id": "testing.approve#2",
  "ok": true,
  "result": [
    { "ok": true, "result": null },
    { "ok": true, "result": { "id": "00000000-0000-7000-8000-000000000001" }, "replayed": false, "extra_keys": [] }
  ]
}
```

- A `script` line that was taken: `"result": null`. A line that fails does not end the test: write its error and go on.
- `sent`: `[{"method": …, "path": …, "json": …, "idempotency_key": …}]`. A body is always an object, so in PHP write an empty array in `json` as
  `{}`. `sent_posts` and `sent_asks`: the bodies, with the API's names.
- **A mistake** is a wrong or missing line in the test: `{"type": "mistake", "message": "…"}`. Look for the SDK's own errors first, and
  write those as always: a mistake that is one of them fails the case.

  | Language | A mistake is |
  |---|---|
  | Python | an `AssertionError` |
  | PHP | an `\AssertionError` |
  | Go | what the fake told `t` during the line, whatever the call returned. Give `New` a `t` of the driver that notes it |
  | Rust | a panic during the line; its text is the message |
  | TypeScript | an `Error` that is none of the SDK's |

- The runner looks for names in the text of a mistake as your language writes them: `no_answer`, `noAnswer`, `NoAnswer`.

**`testing.signed_event`** takes `secret`, `type` and `data`, and returns `{"payload": "<the text>", "headers": {…}}`, the header names in lower
case. In Go a `*beepy.WebhookError` that was handed to `t` is the error of the call. The runner gives the event to `webhook.verify` in the next step.

**No request may leave the fake**: the mock expects none, so one that reaches it fails the case. The answer must be there within
**2 seconds**, also after a wait of an hour.

Python has two clients on one fake: run the kit a second time with `AsyncBeepy` and `fake.async_client` (`python -m kit_driver --async`).

## Sleep and clock

No test waits for real, so the SDK's sleep and clock are replaced through its own hooks, which are not public.

- **Sleep** of `n` seconds: `POST <kit_url>/__kit/sleep` with the JSON body `{"s": n}` (a number, parts of a second allowed) and
  `Content-Type: application/json`. The answer is `{"now_ms": …}`. Then return; do not sleep for real.
- **Clock:** `now_ms` of the call, and after each sleep the `now_ms` it answered. Keep it in one variable, and turn it into the unit your
  SDK's clock uses. Never read the real clock.
- Send the sleep with a plain HTTP call of the driver, not with the SDK. A sleep that fails is a `driver` error.
- Time-outs of a request stay real. They are the platform's, and `retry.timeout` tests them with a limit of 0.2 s.
  `retry.redirect-without-body` has a limit of 1 s, which only an SDK that waits for the body reaches.

The mock keeps sleeps and requests in one list, so a case can say "request, 2 seconds, the same request again".

## What the mock checks

It listens on `127.0.0.1`, over plain HTTP, and plays one case at a time. Requests must come in the order of the case. Every answer
closes its connection, so an HTTP client that repeats a request by itself on a kept connection does not disturb a case.

**Each request against the case, in full:**
- the method, and the path after percent-decoding; where a case gives `raw_path`, also the path exactly as sent;
- the query as an exact set. The case lists none → there must be none;
- every header the case lists;
- the body as JSON, equal in value. The case lists none → there must be no body.

**Every request, whether the case mentions it or not:**
- `Authorization` is `Bearer` and the case's key, and the key is not in the URL;
- `User-Agent` holds `beepy-sdk-<sdk>/<version>` as `hello` gave them;
- `Content-Type` is `application/json` when there is a body, and not there when there is none;
- `Idempotency-Key` is there exactly when the case lists it;
- there is no `Cookie`.

A request that does not match, or one too many, gets `400` with the problem code `kit_mismatch`, and the case fails with the
difference, whatever the driver reports. The case also fails when a request or a sleep is missing at the end, or when the SDK slept
where the case has no sleep. Sleeps next to each other are added up first; a total of 0 counts as no sleep.

**Results:** a missing key and `null` are equal. Numbers are compared by value. A `fixture` means every field; an object written in the
case means the fields it lists.

## Reading a case

When a case fails, open its file: it is the whole conversation. The form is in `checks/case.schema.json`.

- `call`: the op and its arguments. An ask given to `approved` may be a `fixture` there; the driver gets the whole ask.
- `client`: options other than the defaults; `{mock}` in `base_url` stands for the mock's address.
- `timeline`: each `request` the SDK must send with the answer it gets (`respond`), and the sleeps between them (`sleep_s`, exact or
  from `min` to `max`).
- A header is exact text, or `{"match": "<pattern>"}`, `{"capture": "<name>"}` (remember it; may also have a `match`),
  `{"same": "<name>"}` (the remembered value again), `{"absent": true}`.
- An answer is a `status` with at most one of `fixture` (with `merge`: fields put over it), `json`, `problem`, `text`; or
  `{"drop": true}` (the connection closes without an answer); or `{"redirect": true}` (a `302`). `delay_ms` makes it late.
  A redirect may have a `body`: `cut` closes the connection in the middle of it, `never` keeps the connection open and sends none.
  A `text` with a JSON `content-type` is JSON written by hand, for a number like `3.0`.
- `expect`: what the driver must report. `{"match": "<pattern>"}` in it is any text that fits, `{"not": …}` any value but this one.
- `{"result_of": 1, "field": "payload"}` is what an earlier step returned. `"now": "real"` starts a call at the real time.
- A case of `testing.fake` has no `timeline`, and each line has its own `expect`; without one it must only succeed. The driver never gets
  it. A failed line reads `#2 <title>: line 3 (asks.get): …`. In a mistake, `names` are kit names the text must hold, `says` are texts.
- A case with `steps` holds several calls. Each is its own `call` line, with the `id` `<case>#1`, `<case>#2` …

A webhook vector is the same idea: `secret`, `tolerance_s`, `now` (Unix seconds, may have parts of one), `headers`, `payload`,
`expect`. With `steps`, each step names only what differs.

## What the kit cannot see

An SDK that passes every case still needs tests of its own for these:

| What | Why no case shows it |
|---|---|
| The last read of a wait ends after 10 s | It would take 10 s of real time. The cases check that it is one try |
| The cancel of an ask with other details ends after 10 s | The same: it would take real time |
| An empty `about`, `where`, `changes` or `checks` | It is refused where the language can tell it from one that was not given. Go cannot |
| Certificates, and an unknown or wrong one | The mock is plain HTTP |
| No proxy for `localhost`, `127.0.0.1` and `[::1]` | The runner tells the driver to use none |
| An answer that is too large, or packed and broken | The mock sends small answers, never packed |
| Answers with a `1xx` status | The mock sends none |
| Whole numbers above 2^53 in `metadata` and `data` | The runner reads answers with JavaScript, which rounds them |
| Header names of a `RawResponse` | The driver writes them in lower case |
| How often the fake was asked | Its client has no `on_retry`, and a call is listed once. The cases check that a `503` ends in the SDK's own error |
| A real key in the environment that the fake must not read | The driver's environment has only a made-up one, and the fake shows no header |
| A test that catches every error and still has to fail; several threads on one fake | The driver reads each line's error by itself |
| The normal import does not load the test helper | The driver loads it |
| The checks of the Laravel facade, and `AsyncBeepy` when a call is cancelled | There is no op for them |
| The key or a secret in what an error carries beside its text | The driver hands on only the fields listed above |

## Running it

Copy `templates/scripts/kit` to `scripts/kit`, and write `kit.lock` beside it, in the root of your repository:

```json
{ "version": "1.0.0", "sha256": "<the sha256 of sdk-kit-1.0.0.tar.gz, 64 hex digits>" }
```

```bash
node scripts/kit --driver "<command>"
```

It fetches that release of the kit into `.kit/` (keep that folder out of git), checks its sha256 and runs, in your repository's root:

```bash
node .kit/runner/run.mjs --coverage coverage.json --driver "<command>"
```

What else you write is passed on: `--only retry` plays the cases whose id starts with `retry`. The exit code is 0 when all is well, 1 when something failed, 2 when the
call was wrong. `--differences` belongs to the TypeScript SDK, which is older than the kit; a new SDK has no such list. To see the
kit at work, run it against that SDK, in the kit's folder:

```bash
npm ci --ignore-scripts --prefix drivers/typescript
```
```bash
node runner/run.mjs --driver "node drivers/typescript/driver.mjs" --differences drivers/typescript/differences.json
```

With a local copy of the kit, set `BEEPY_KIT_DIR` to its folder before you run `scripts/kit`; nothing is fetched then.
In CI that is refused. You need Node 22 or newer.

| Language | Driver command |
|---|---|
| Python | `python -m kit_driver`, and once more with `--async` |
| PHP | `php kit/driver.php` |
| Go | `go run ./internal/kitdriver` |
| Rust | `cargo run --quiet --example kit_driver` |

`coverage.json` lists **every** op of `interface.json`, and its `built` ops are exactly the `ops` of `hello`:

```json
{
  "ops": {
    "posts.create": { "status": "built" },
    "posts.list": { "status": "left_out", "reason": "Comes with the next release." }
  }
}
```

A case that needs a left-out op is not played; the run prints it as a warning. Never leave an op out to get a green run.

## The live check

Right before a release, `node scripts/kit live --driver "<command>"` makes ten calls to the real API with the test key in
`BEEPY_SMOKE_KEY`, through the same driver. Nothing in the driver changes for it: `base_url` is then the real address, the sleep really
waits, and `now_ms` is the real time. A driver that knows the mock's address, or a key, by heart fails here.
[`checklists/RELEASE.md`](checklists/RELEASE.md#the-live-check) names the calls and what the key needs. Run it in the release job only.

## Before you say it works

- The driver has no `if` about a single case, and no expected value.
- `result` comes from the typed object. Take one field out of a model and see a case fail.
- Break the SDK on purpose (a new idempotency key on each try) and see a case fail.
- Nothing but answers is on standard output, also when the SDK fails.
- The driver and its hooks are not in the published package.

A case that looks wrong is a question for the kit. Do not skip it or work around it in an SDK: the other SDKs are held to the same case.
