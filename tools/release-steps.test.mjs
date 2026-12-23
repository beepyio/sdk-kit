// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs the steps of the Release workflows: what the gate lets through, and what the approved job does.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { base, git, KIT, newFolder, repository, runStep, scriptOf, steps, TEMPLATES } from "./lib/steps.mjs";

describe("the steps of the Release workflows", steps, () => {
  const ENVIRONMENT = "api repos/beepyio/example/environments/release";
  const GOOD = {
    [ENVIRONMENT]: { protection_rules: [{ type: "required_reviewers" }, { type: "branch_policy" }] },
    [`${ENVIRONMENT}/deployment-branch-policies`]: { branch_policies: [{ name: "main", type: "branch" }] },
  };
  function runGate({ workflow = KIT, version = "1.2.3\n", file = "VERSION", manifest = "1.2.3", events = ["push"], gh = GOOD, isPrivate = "false", change = () => {} } = {}) {
    const repo = repository({ [file]: version, ".release-please-manifest.json": JSON.stringify({ ".": manifest }) });
    change(repo);
    const script = scriptOf(`${workflow}/release.yml`, "gate", "id: gate");
    const env = { GITHUB_SHA: repo.head(), PRIVATE: isPrivate, VERSION_FILE: file };
    return Promise.all(events.map((event) => runStep(script, { cwd: repo.root, gh, env: { ...env, GITHUB_EVENT_NAME: event } })));
  }

  test("gate: a merged Release PR may go on", async () => {
    const [{ status, outputs, text }] = await runGate();
    assert.deepEqual([status, outputs], [0, { version: "1.2.3", release: "true" }], text);
  });

  test("gate of an SDK: the version comes out of its version file", async () => {
    const [{ status, outputs, text }] = await runGate({ workflow: TEMPLATES, file: "version.go", version: 'package beepy\n\nconst version = "1.2.3" // x-release-please-version\n' });
    assert.deepEqual([status, outputs], [0, { version: "1.2.3", release: "true" }], text);
  });

  for (const [what, options, says] of [
    ["a private repository", { isPrivate: "true" }, /the repository is private/],
    ["another version in the manifest", { manifest: "1.2.4" }, /the version file says 1\.2\.3, .* says 1\.2\.4/],
    ["a pre-release version", { version: "1.2.3-beta.1\n" }, /which is not X\.Y\.Z/],
    ["a tag that exists", { change: ({ root }) => git(root, "tag", "v1.2.3") }, /the tag v1\.2\.3 exists/],
    ["a commit that is not on main", { change: ({ root }) => git(root, "commit", "-q", "--allow-empty", "-m", "x") }, /this commit is not on main/],
    ["no release environment", { gh: {} }, /the release environment does not exist/],
    ["no reviewer", { gh: { ...GOOD, [ENVIRONMENT]: { protection_rules: [{ type: "branch_policy" }] } } }, /has no required reviewer/],
    ["an environment for every branch", { gh: { [ENVIRONMENT]: GOOD[ENVIRONMENT] } }, /it takes: anything/],
    ["an environment for more than main", { gh: { ...GOOD, [`${ENVIRONMENT}/deployment-branch-policies`]: { branch_policies: [{ name: "main" }, { name: "v*", type: "tag" }] } } }, /it takes: branch main, tag v\*/],
  ]) {
    test(`gate: ${what} stops a release, and a dry run names it`, async () => {
      const [release, dry] = await runGate({ ...options, events: ["push", "workflow_dispatch"] });
      assert.equal(release.status, 1, release.text);
      assert.match(release.text, /::error::/);
      assert.match(release.text, says);
      assert.equal(release.outputs.release, undefined);
      assert.deepEqual([dry.status, dry.outputs.release], [0, "false"], dry.text);
      assert.match(dry.text, says);
    });
  }

  test("gate: the commit that brings the release files releases nothing", async () => {
    const [{ status, outputs, text }] = await runGate({ manifest: "0.0.0", gh: {} });
    assert.deepEqual([status, outputs.release], [0, "false"], text);
    assert.match(text, /::notice::no Release PR has been merged yet/);
  });

  const tagStep = (at) =>
    runStep(scriptOf(`${TEMPLATES}/release.yml`, "publish", "The tag is on this commit"), {
      cwd: base,
      gh: { "api repos/beepyio/example/git/ref/tags/v1.2.3": at === null ? null : { object: { sha: at } } },
      env: { TAG: "v1.2.3", GITHUB_SHA: "a".repeat(40) },
    });

  test("after release-please, the tag must be on the released commit", async () => {
    assert.equal((await tagStep("a".repeat(40))).status, 0);
    assert.match((await tagStep("b".repeat(40))).text, /is on b+, this run released a+/);
    assert.match((await tagStep(null)).text, /made no tag v1\.2\.3/);
  });

  async function publishFiles({ draft, there }) {
    const cwd = newFolder();
    mkdirSync(join(cwd, "release"));
    writeFileSync(join(cwd, "release/sdk-kit-1.2.3.tar.gz.sha256"), "ours\n");
    const result = await runStep(scriptOf(`${KIT}/release.yml`, "publish", "then the release goes public"), {
      cwd,
      gh: { "release view": { isDraft: draft }, "release download": there, "release upload": "", "release edit": "" },
      env: { TAG: "v1.2.3" },
    });
    return { ...result, wrote: result.calls.filter((c) => /^release (upload|edit)/.test(c)) };
  }

  test("the kit's files go into the draft, and then it is public", async () => {
    const { status, wrote, text } = await publishFiles({ draft: true, there: null });
    assert.equal(status, 0, text);
    assert.match(wrote[0], /^release upload v1\.2\.3 .* release\/sdk-kit-1\.2\.3\.tar\.gz release\/sdk-kit-1\.2\.3\.tar\.gz\.sha256$/);
    assert.match(wrote[1], /^release edit v1\.2\.3 .*--draft=false --latest$/);
  });

  test("a second try leaves a public release as it is, and fails when its files are others", async () => {
    const same = await publishFiles({ draft: false, there: "ours\n" });
    assert.deepEqual([same.status, same.wrote], [0, []], same.text);
    const other = await publishFiles({ draft: false, there: "theirs\n" });
    assert.deepEqual([other.status, other.wrote], [1, []], other.text);
  });
});
