// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs the steps that write a bot's branch and its pull request, and the one that starts CI on it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { KIT_ROOT } from "../checks/lib/kit.mjs";
import { base, git, KIT, newFolder, read, repository, runStep, scriptOf, sha256, steps, TEMPLATES } from "./lib/steps.mjs";

describe("the steps of a bot's branch", steps, () => {
  const startCi = (pulls, runs) =>
    runStep(scriptOf(`${KIT}/release-please.yml`, "start-ci", "PREFIX:"), {
      cwd: base,
      gh: { "pr list": pulls, "api repos/beepyio/example/actions/workflows/ci.yml/runs": runs, "workflow run": "" },
      env: { PREFIX: "release-please--" },
    });
  const pull = (headRefName, isCrossRepository = false) => ({ headRefName, headRefOid: "c".repeat(40), isCrossRepository });

  test("start-ci starts CI on the bot's branch, once per commit", async () => {
    const pulls = [pull("feat/x"), pull("release-please--branches--main"), pull("release-please--from-a-fork", true)];
    const first = await startCi(pulls, { total_count: 0 });
    assert.equal(first.status, 0, first.text);
    assert.deepEqual(first.calls.filter((c) => c.startsWith("workflow run")), ["workflow run ci.yml --repo beepyio/example --ref release-please--branches--main"]);
    assert.equal((await startCi(pulls, { total_count: 1 })).calls.filter((c) => c.startsWith("workflow run")).length, 0);
  });

  test("start-ci fails when GitHub does not answer", async () => {
    assert.notEqual((await startCi(null, { total_count: 0 })).status, 0);
    assert.notEqual((await startCi([pull("release-please--branches--main")], null)).status, 0);
  });

  // kit-bump, and contract-sync after it: the step that looks, then the step that writes the branch.

  const LOCK = (version, sha = "0".repeat(64)) => `${JSON.stringify({ version, sha256: sha }, null, 2)}\n`;
  function released(version, { broken = false } = {}) {
    const served = newFolder();
    const file = `sdk-kit-${version}.tar.gz`;
    writeFileSync(join(served, file), "the kit");
    writeFileSync(join(served, `${file}.sha256`), `${broken ? "0".repeat(64) : sha256("the kit")}  ${file}\n`);
    return { served, gh: { "api repos/beepyio/sdk-kit/releases/latest": { tag_name: `v${version}` } } };
  }
  const look = (repo, release) => runStep(scriptOf(`${TEMPLATES}/kit-bump.yml`, "kit-bump", "id: kit"), { cwd: repo.root, ...release });
  const writeBranch = (path, job, repo, outputs, pulls = []) =>
    runStep(scriptOf(path, job, "id: branch"), {
      cwd: repo.root,
      gh: { "auth setup-git": "", "pr list": pulls, "pr create": "", "pr edit": "", "pr close": "" },
      env: { NEWER: outputs.newer, VERSION: outputs.version ?? "", SHA256: outputs.sha256 ?? "", BRANCH: job },
    });
  const bump = (repo, outputs, pulls) => writeBranch(`${TEMPLATES}/kit-bump.yml`, "kit-bump", repo, outputs, pulls);
  const backToMain = (repo) => git(repo.root, "reset", "-q", "--hard", "origin/main");
  const prCalls = ({ calls }) => calls.filter((c) => /^pr (create|edit|close)/.test(c)).map((c) => c.split(" ").slice(0, 3).join(" "));

  test("kit-bump: a newer kit becomes one branch and one pull request", async () => {
    const repo = repository({ "kit.lock": LOCK("1.9.0"), "a.txt": "a" });
    const found = await look(repo, released("1.10.0"));
    assert.deepEqual([found.status, found.outputs], [0, { newer: "true", version: "1.10.0", sha256: sha256("the kit") }], found.text);

    const first = await bump(repo, found.outputs);
    assert.deepEqual([first.status, first.outputs, prCalls(first)], [0, { pushed: "true" }, ["pr create --repo"]], first.text);
    assert.deepEqual(JSON.parse(git(repo.remote, "show", "kit-bump:kit.lock")), { version: "1.10.0", sha256: sha256("the kit") });
    assert.equal(git(repo.remote, "log", "-1", "--format=%s", "kit-bump"), "chore: bump the kit to 1.10.0");
    assert.equal(git(repo.remote, "rev-parse", "kit-bump^"), git(repo.remote, "rev-parse", "main"));

    backToMain(repo);
    const second = await bump(repo, found.outputs, [{ number: 7, isCrossRepository: false }]);
    assert.deepEqual([second.status, second.outputs, prCalls(second)], [0, {}, ["pr edit 7"]], second.text);

    backToMain(repo);
    writeFileSync(join(repo.root, "a.txt"), "b");
    git(repo.root, "commit", "-qam", "main moves");
    git(repo.root, "push", "-q", "origin", "main");
    assert.equal((await bump(repo, found.outputs, [{ number: 7, isCrossRepository: false }])).outputs.pushed, "true");
    assert.equal(git(repo.remote, "show", "kit-bump:a.txt"), "b");
  });

  test("kit-bump: with the newest kit on main, the pull request and the branch go", async () => {
    const repo = repository({ "kit.lock": LOCK("1.10.0") });
    git(repo.root, "push", "-q", "origin", "main:kit-bump");
    const found = await look(repo, released("1.9.0"));
    assert.deepEqual([found.status, found.outputs], [0, { newer: "false" }], found.text);
    const closed = await bump(repo, found.outputs, [{ number: 7, isCrossRepository: false }]);
    assert.deepEqual([closed.status, prCalls(closed)], [0, ["pr close 7"]], closed.text);
    assert.equal(git(repo.remote, "branch", "--list", "kit-bump"), "");
    const again = await bump(repo, found.outputs, [{ number: 8, isCrossRepository: true }]);
    assert.deepEqual([again.status, prCalls(again)], [0, []], again.text);
  });

  test("kit-bump: a file with another sha256, or none, is not taken", async () => {
    const repo = repository({ "kit.lock": LOCK("1.0.0") });
    const wrong = await look(repo, released("1.1.0", { broken: true }));
    assert.deepEqual([wrong.status, wrong.outputs], [1, {}], wrong.text);
    assert.equal((await look(repo, { ...released("1.1.0"), served: "/none" })).status, 1);
    assert.equal((await look(repo, { served: "/none", gh: {} })).status, 1);
  });

  const SYNC = `${KIT}/contract-sync.yml`;
  const contract = read("contract/public.v1.yaml");
  const COMMIT = "0123456789abcdef0123456789abcdef01234567";
  const newer = contract.replace(/\n {2}version: \S+\n/, "\n  version: 99.0.0\n");
  const { contract_version: current } = JSON.parse(read("contract/SOURCE.json"));
  function sync(published) {
    const repo = repository({ "README.md": "x" });
    for (const dir of ["contract", "interface", "checks", "tools"]) cpSync(join(KIT_ROOT, dir), join(repo.root, dir), { recursive: true });
    git(repo.root, "add", "-A");
    git(repo.root, "commit", "-qm", "the kit");
    git(repo.root, "push", "-q", "origin", "main");
    const served = newFolder();
    writeFileSync(join(served, "public.v1.yaml"), published);
    const check = () => runStep(scriptOf(SYNC, "contract-sync", "id: contract"), { cwd: repo.root, served, gh: { "api repos/beepyio/beepy-cli/commits": [{ sha: COMMIT }] } });
    return { repo, check };
  }

  test("contract-sync: an addition becomes one pull request with the list of what is new", async () => {
    const published = newer.replace("\n        - invalid_request\n", "$&        - too_loud\n");
    const { repo, check } = sync(published);
    const found = await check();
    assert.deepEqual([found.status, found.outputs], [0, { newer: "true", version: "99.0.0" }], found.text);
    assert.match(found.text, /too_loud/);
    // The step after it finds the report in the same temporary folder.
    const write = (pulls) => {
      const script = `printf 'the report\\n' > "$RUNNER_TEMP/report.md"\n${scriptOf(SYNC, "contract-sync", "id: branch")}\ncat "$RUNNER_TEMP/body.md"`;
      return runStep(script, {
        cwd: repo.root,
        gh: { "auth setup-git": "", "pr list": pulls, "pr create": "", "pr edit": "" },
        env: { NEWER: "true", VERSION: "99.0.0", BRANCH: "contract-sync" },
      });
    };
    const first = await write([]);
    assert.deepEqual([first.status, first.outputs, prCalls(first)], [0, { pushed: "true" }, ["pr create --repo"]], first.text);
    assert.match(first.text, /the report\n\nWhat is new needs its names/);
    assert.equal(execFileSync("git", ["show", "contract-sync:contract/public.v1.yaml"], { cwd: repo.remote, encoding: "utf8" }), published);
    assert.equal(JSON.parse(git(repo.remote, "show", "contract-sync:contract/SOURCE.json")).commit, COMMIT);

    // The next day only the time of reading differs: nothing is pushed.
    backToMain(repo);
    assert.equal((await check()).status, 0);
    const source = join(repo.root, "contract/SOURCE.json");
    writeFileSync(source, readFileSync(source, "utf8").replace(/"read_at": ".*"/, '"read_at": "2030-01-01T00:00:00Z"'));
    const second = await write([{ number: 3, isCrossRepository: false }]);
    assert.deepEqual([second.status, second.outputs, prCalls(second)], [0, {}, ["pr edit 3"]], second.text);
  });

  test("contract-sync: the same contract changes nothing, one that takes something away fails", async () => {
    const same = await sync(contract).check();
    assert.deepEqual([same.status, same.outputs], [0, { newer: "false", version: current }], same.text);
    const { repo, check } = sync(newer.replace("\n        - invalid_request\n", "\n"));
    const refused = await check();
    assert.deepEqual([refused.status, refused.outputs], [1, {}], refused.text);
    assert.match(refused.text, /the value "invalid_request" is gone[\s\S]*::error::/);
    assert.equal(git(repo.root, "status", "--porcelain"), "");
  });
});
