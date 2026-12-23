# Beepy SDK kit

<p>
  <a href="https://github.com/beepyio/sdk-kit/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/beepyio/sdk-kit?label=release&color=264D83&style=flat-square&labelColor=13253D"></a>
  <a href="https://github.com/beepyio/sdk-kit/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/beepyio/sdk-kit/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-545B65?style=flat-square&labelColor=13253D"></a>
</p>

The shared tests of the [Beepy](https://beepy.io) SDKs. Every SDK plays the same cases against the same mock API, so a retry, an
error or an approval works the same in every language.

> **You do not install this.** To send posts and asks from your code, take an SDK: [docs.beepy.io/sdks](https://docs.beepy.io/sdks).
> This repository is for people who work on the SDKs.

## What is inside

| Part | What it does |
|---|---|
| Names | every method, type and error, with its name in each language |
| Cases | what an SDK must send, return and raise: retries, waits, errors, webhook signatures |
| Mock API | a small local server that plays the Beepy API and checks each request |
| Runner | plays the cases on an SDK and says what differs |
| Templates | the release and CI files that the SDK repositories share |

## Run it

You need Node.js 22 or newer. An SDK repository names its kit version in `kit.lock`. This downloads that release, checks its
SHA-256 and plays the cases, here in the Go SDK:

```sh
node scripts/kit --driver "go run ./internal/kitdriver"
```

In this repository, with the TypeScript SDK:

```sh
npm ci --ignore-scripts --prefix drivers/typescript
node runner/run.mjs --driver "node drivers/typescript/driver.mjs" --differences drivers/typescript/differences.json
```

The mock runs on your computer. No case calls the real API or needs a real key.

## More

- **The guide:** [`KIT.md`](KIT.md) explains the cases and how to connect an SDK.
- **Changes:** [`CHANGELOG.md`](CHANGELOG.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).
- **API:** [API reference](https://docs.beepy.io/api).
- **Help:** [Beepy support](https://beepy.io/support) for your account or delivery.
- **Security:** report problems privately, as [`SECURITY.md`](SECURITY.md) describes.
- **License:** [MIT](LICENSE). Copyright (c) 2026 Joystery Ltd.
