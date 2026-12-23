// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// The rules that all workflow files keep, and the small steps.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KIT_ROOT } from "../checks/lib/kit.mjs";
import { base, jobOf, KIT, read, repository, runStep, scriptOf, steps, TEMPLATES } from "./lib/steps.mjs";

const files = [KIT, TEMPLATES].flatMap((dir) => readdirSync(join(KIT_ROOT, dir)).filter((n) => n.endsWith(".yml")).map((n) => `${dir}/${n}`));

// What every workflow file keeps.

const ACTIONS = ["checkout", "setup-node", "upload-artifact", "download-artifact"].map((n) => `actions/${n}`).concat("googleapis/release-please-action", "github/codeql-action", "ossf/scorecard-action");
for (const path of files) {
  test(`${path} keeps the rules of all workflows`, () => {
    const text = read(path);
    for (const [, use] of text.matchAll(/uses: (.+)/g)) {
      if (use === "./.github/workflows/ci.yml") continue;
      const [, name, version] = /^([\w-]+\/[\w-]+)(?:\/[\w-]+)?@[0-9a-f]{40} # (v\d+\.\d+\.\d+)$/.exec(use) ?? [];
      assert.ok(ACTIONS.includes(name) && version, `${use} is not pinned, or not one of ours`);
    }
    assert.equal(text.match(/uses: actions\/checkout@/g)?.length ?? 0, text.match(/persist-credentials: false/g)?.length ?? 0);
    assert.match(text, /\npermissions:(\n  contents: read\n| \{\}\n| read-all\n)/);
    assert.ok(!text.includes("pull_request_target"));
    assert.ok(!/run:.*\$\{\{/.test(text), "a value goes into a script through env, never into its text");
    const jobs = text.slice(text.indexOf("\njobs:"));
    assert.equal(jobs.match(/\n    runs-on:/g)?.length ?? 0, jobs.match(/\n    timeout-minutes:/g)?.length ?? 0, "a job has no time limit");
  });
}

test("the Release PR workflow is the same in the kit and in every SDK", () => {
  assert.equal(read(`${KIT}/release-please.yml`), read(`${TEMPLATES}/release-please.yml`));
});

test("start-ci and remove-waiting-runs differ only in the job and the branch", () => {
  const plain = (path, job, first, branch) =>
    jobOf(path, job).replaceAll(`needs: ${first}`, "needs: X").replace(/if: .*/, "if: X").replace(`PREFIX: ${branch}\n`, "PREFIX: X\n").trimEnd();
  for (const job of ["start-ci", "remove-waiting-runs"]) {
    const one = plain(`${KIT}/release-please.yml`, job, "release-pr", "release-please--");
    assert.equal(plain(`${TEMPLATES}/kit-bump.yml`, job, "kit-bump", "kit-bump"), one);
    assert.equal(plain(`${KIT}/contract-sync.yml`, job, "contract-sync", "contract-sync"), one);
  }
});

for (const path of [`${KIT}/release.yml`, `${TEMPLATES}/release.yml`]) {
  test(`${path}: only the approved job writes, and only for a push`, () => {
    const publish = jobOf(path, "publish");
    assert.match(publish, /needs: \[gate, ci, build\]\n    if: \$\{\{ github\.event_name == 'push' && needs\.gate\.outputs\.release == 'true' \}\}/);
    assert.match(publish, /\n    environment: release\n/);
    const rest = read(path).replace(publish, "");
    assert.ok(!/^\s+[a-z-]+: write\b/m.test(rest) && !rest.includes("secrets."));
    assert.ok(!read(path).includes("cancel-in-progress: true"));
  });
}

test("the release's checks have a queue of their own", () => {
  const group = (path) => /\n {2}group: (.+)/.exec(read(path))[1];
  assert.equal(group(`${KIT}/ci.yml`), "checks-${{ github.workflow }}-${{ github.ref }}");
  assert.equal(group(`${KIT}/release.yml`), "release-${{ github.ref }}");
});

test("the template's order: live check, registry, tag, after-check; the secret is in one step", () => {
  const publish = jobOf(`${TEMPLATES}/release.yml`, "publish");
  const at = ["Live check", "FILL IN the registry", "The tag and the GitHub Release", "The tag is on this commit", "anyone can install"].map((t) => publish.indexOf(t));
  assert.ok(at.every((n, i) => n > (at[i - 1] ?? 0)), at.join());
  assert.equal(read(`${TEMPLATES}/release.yml`).match(/secrets\./g).length, 1);
});

test("a step of the template that nobody wrote stops the release", () => {
  const text = read(`${TEMPLATES}/release.yml`);
  assert.equal(text.match(/- name: FILL IN/g).length, text.match(/release\.yml is not finished/g).length);
});

test("the title of a pull request follows Conventional Commits", { skip: steps.skip }, async () => {
  const check = async (TITLE) => (await runStep(scriptOf(`${TEMPLATES}/pr-title.yml`, "conventional-commits", "Check the title"), { cwd: base, env: { TITLE } })).status;
  assert.deepEqual(await Promise.all(["feat: add a method", "fix(retry)!: wait", "Add a method", "feat:add"].map(check)), [0, 0, 1, 1]);
});

test("CodeQL reads the language of the repository it is in", { skip: steps.skip }, async () => {
  const languages = async (file) => (await runStep(scriptOf(`${TEMPLATES}/codeql.yml`, "analyze", "id: languages"), { cwd: repository({ [file]: "" }).root })).outputs.list;
  assert.deepEqual(await Promise.all(["pyproject.toml", "go.mod", "Cargo.toml", "composer.json"].map(languages)), ["actions,python", "actions,go", "actions,rust", "actions"]);
});

test("release-please raises the version file, and the first release is 1.0.0", () => {
  const config = JSON.parse(read("release-please-config.json"));
  assert.deepEqual([config["release-type"], config.packages["."]["version-file"], config.draft, config["force-tag-creation"]], ["simple", "VERSION", true, true]);
  assert.ok(existsSync(join(KIT_ROOT, ".release-please-manifest.json")));
});
