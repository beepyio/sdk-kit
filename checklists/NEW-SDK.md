# A new SDK repository

What one repository needs so that it is checked and released like the others. [`KIT.md`](../KIT.md) says how to write the driver.

## Files to copy

| From the kit | To | Change |
|---|---|---|
| `templates/scripts/kit` | `scripts/kit` | nothing |
| `templates/workflows/release-please.yml`, `kit-bump.yml`, `codeql.yml`, `scorecard.yml`, `pr-title.yml` | `.github/workflows/` | nothing |
| `templates/workflows/release.yml` | `.github/workflows/release.yml` | each `FILL IN`, and nothing else. A step nobody wrote stops the release |
| `templates/release-please-config.json` | `release-please-config.json` | the name and the version file |

A fix in one of them is made here first and then copied to every repository.

## Files to write

- [ ] `kit.lock`: `{"version": "X.Y.Z", "sha256": "<sha256 of sdk-kit-X.Y.Z.tar.gz>"}`, as the kit's release shows them.
- [ ] `.release-please-manifest.json`: `{".": "0.0.0"}` until the first Release PR is merged.
- [ ] The version file has its version on a line that ends with the comment `x-release-please-version`. It stands under `extra-files` in
      `release-please-config.json`, never under `version-file`: that one is written anew with nothing but the number in it. Rust uses
      the release type `rust` and has no `extra-files`.
- [ ] `VERSION_FILE` in `release.yml` names the same file. The first `X.Y.Z` in it is the version.
- [ ] `coverage.json` with every op.
- [ ] `.kit/` is in `.gitignore`.
- [ ] `.github/workflows/ci.yml`, below.

## `ci.yml`

- [ ] It starts on a push to `main`, a pull request, once a week, `workflow_dispatch` and `workflow_call`. The last two are how a
      bot's pull request and a release get their checks.
- [ ] Its queue is exactly this. With the group of `release.yml` a release would cancel itself:
      ```yaml
      concurrency:
        group: checks-${{ github.workflow }}-${{ github.ref }}
        cancel-in-progress: ${{ github.event_name == 'pull_request' }}
      ```
- [ ] Jobs: `quality` (format, lint, types, the SDK's own tests, public names, dependency audit, gitleaks, package contents), `test`
      (every supported version on Ubuntu; one macOS and one Windows job, not on a push), `kit`.
- [ ] No job hangs on `github.event_name == 'pull_request'` alone: a bot's pull request is checked by a `workflow_dispatch` run.
- [ ] The job `kit` sets up Node 22 or newer and the language, then runs `node scripts/kit --driver "<command>"`.
- [ ] `permissions: contents: read`, `persist-credentials: false` at each checkout, every action pinned to a commit.

## Settings on GitHub (a maintainer)

- [ ] Environment `release`: a required reviewer; deployment branches: `main` and nothing else.
- [ ] Secret `BEEPY_SMOKE_KEY` in that environment, not in the repository: a **test** API key
      ([what it needs](RELEASE.md#the-live-check)).
- [ ] A tag ruleset on `v*` that blocks updates and deletions.
- [ ] Actions → General → "Allow GitHub Actions to create and approve pull requests".
- [ ] No required status check on `main`: a bot's pull request never gets one by itself, so it could never be merged.

## Before the first release

- [ ] The kit is green, with no op left out by accident.
- [ ] A dry run of the workflow Release is green; its gate names what is still missing.
- [ ] The repository is public.
- [ ] The registry knows the repository, where it has to.
- [ ] Right after the release: take the line `release-as` out of `release-please-config.json`.
