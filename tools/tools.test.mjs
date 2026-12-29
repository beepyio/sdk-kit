// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Tests of the tools and of scripts/kit, each in a folder of its own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { KIT_ROOT } from "../checks/lib/kit.mjs";
import { pack } from "./pack.mjs";
import { checksText, releaseLines } from "./release-all.mjs";
import { takeContract } from "./take-contract.mjs";

const base = mkdtempSync(join(tmpdir(), "beepy-kit-tools-"));
after(() => rmSync(base, { recursive: true, force: true }));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
let folders = 0;
const newFolder = () => {
  const folder = join(base, String((folders += 1)));
  mkdirSync(folder);
  return folder;
};

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const contractFolder = () => {
  const root = newFolder();
  for (const dir of ["contract", "interface"]) cpSync(join(KIT_ROOT, dir), join(root, dir), { recursive: true });
  return root;
};
const contract = readFileSync(join(KIT_ROOT, "contract/public.v1.yaml"), "utf8");
/** The list of error codes, up to its first value. */
const CODES = /\n {4}ErrorCode:\n(?: {6}(?!enum:).*\n)* {6}enum:\n/;
const newer = contract.replace(/\n {2}version: \S+\n/, "\n  version: 99.0.0\n");

test("an addition is taken, with its source", () => {
  const root = contractFolder();
  const text = newer.replace(CODES, "$&        - too_loud\n");
  const { state, report } = takeContract({ root, text, commit: COMMIT, now: new Date("2027-01-02T03:04:05.678Z") });
  assert.equal(state, "taken");
  assert.match(report, /New error codes[\s\S]*too_loud/);
  assert.equal(readFileSync(join(root, "contract/public.v1.yaml"), "utf8"), text);
  const source = JSON.parse(readFileSync(join(root, "contract/SOURCE.json"), "utf8"));
  assert.deepEqual(
    [source.commit, source.read_at, source.sha256, source.contract_version, source.path],
    [COMMIT, "2027-01-02T03:04:05Z", sha256(text), "99.0.0", "packages/sdk/openapi/public.v1.yaml"],
  );
});

test("a contract that takes something away is refused, and nothing is written", () => {
  const root = contractFolder();
  const text = newer.replace(new RegExp(`${CODES.source} {8}- \\w+\\n`), (all) => all.replace(/ {8}- \w+\n$/, ""));
  assert.notEqual(text, newer);
  const refused = takeContract({ root, text, commit: COMMIT });
  assert.equal(refused.state, "refused");
  assert.equal(readFileSync(join(root, "contract/public.v1.yaml"), "utf8"), contract);
  const line = /- `(ErrorCode: .*)`/.exec(refused.report)[1];
  assert.throws(() => takeContract({ root, text, commit: COMMIT, accept: ["something else"] }), /did not refuse this/);
  assert.equal(takeContract({ root, text, commit: COMMIT, accept: [line] }).state, "taken");
});

test("the same contract changes nothing", () => {
  assert.equal(takeContract({ root: contractFolder(), text: contract, commit: COMMIT }).state, "same");
});

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Kit", "-c", "user.email=kit@example.com", ...args], { cwd, stdio: "pipe" });
/** A small kit in a repository, whose runner prints its arguments. */
function smallKit() {
  const root = newFolder();
  mkdirSync(join(root, "runner"));
  mkdirSync(join(root, ".github"));
  writeFileSync(join(root, "VERSION"), "1.2.3\n");
  writeFileSync(join(root, ".gitattributes"), "/.github export-ignore\n");
  writeFileSync(join(root, ".github/x.yml"), "x\n");
  for (const name of ["run", "live"]) writeFileSync(join(root, `runner/${name}.mjs`), `console.log("${name}", ...process.argv.slice(2));\n`);
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "x");
  return root;
}

test("the packed kit has the version's name, its sha256, and no file that is marked to stay out", () => {
  const root = smallKit();
  const folder = newFolder();
  const first = pack({ root, folder });
  const bytes = readFileSync(join(folder, "sdk-kit-1.2.3.tar.gz"));
  assert.equal(readFileSync(join(folder, "sdk-kit-1.2.3.tar.gz.sha256"), "utf8"), `${sha256(bytes)}  sdk-kit-1.2.3.tar.gz\n`);
  const names = execFileSync("tar", ["-tzf", "-"], { input: bytes, encoding: "utf8" }).split(/\r?\n/);
  assert.ok(names.includes("sdk-kit-1.2.3/runner/run.mjs"));
  assert.ok(!names.some((n) => n.includes(".github")));
  assert.equal(pack({ root, folder }).sha256, first.sha256, "the same commit gives the same file");
  writeFileSync(join(root, "VERSION"), "1.2.4\n");
  assert.throws(() => pack({ root, folder }), /outside of the last commit/);
});

/** An SDK repository with scripts/kit, and a GitHub that has one release of the kit. */
function sdkRepository(change = {}) {
  const folder = newFolder();
  const { sha256: packed } = pack({ root: smallKit(), folder });
  const root = newFolder();
  mkdirSync(join(root, "scripts"));
  cpSync(join(KIT_ROOT, "templates/scripts/kit"), join(root, "scripts/kit"));
  writeFileSync(join(root, "kit.lock"), JSON.stringify({ version: "1.2.3", sha256: packed, ...change }));
  const hook = join(root, "github.mjs");
  writeFileSync(
    hook,
    `import { readFileSync, appendFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  appendFileSync(${JSON.stringify(join(root, "fetched"))}, url + "\\n");
  if (url !== "https://github.com/beepyio/sdk-kit/releases/download/v1.2.3/sdk-kit-1.2.3.tar.gz") return new Response("", { status: 404 });
  return new Response(readFileSync(${JSON.stringify(join(folder, "sdk-kit-1.2.3.tar.gz"))}));
};\n`,
  );
  const run = (args, env = {}) => {
    const { CI: _ci, BEEPY_KIT_DIR: _dir, ...clean } = process.env;
    const url = new URL(`file://${hook.replaceAll("\\", "/").replace(/^(?=[A-Za-z]:)/, "/")}`).href;
    return spawnSync(process.execPath, ["--import", url, join(root, "scripts/kit"), ...args], { env: { ...clean, ...env }, encoding: "utf8" });
  };
  const fetched = () => (existsSync(join(root, "fetched")) ? readFileSync(join(root, "fetched"), "utf8").trim().split("\n").length : 0);
  return { root, run, fetched };
}

test("scripts/kit fetches the release once, and runs it with the coverage file", () => {
  const { run, fetched, root } = sdkRepository();
  const first = run(["--driver", "my driver", "--only", "retry"]);
  assert.deepEqual([first.status, first.stdout.trim()], [0, "run --coverage coverage.json --driver my driver --only retry"], first.stderr);
  assert.ok(existsSync(join(root, ".kit/VERSION")));
  assert.equal(run(["live", "--driver", "my driver"]).stdout.trim(), "live --driver my driver");
  assert.equal(fetched(), 1);
});

test("scripts/kit takes no file with another sha256", () => {
  const { run, root } = sdkRepository({ sha256: "0".repeat(64) });
  const { status, stderr } = run(["--driver", "x"]);
  assert.equal(status, 2);
  assert.match(stderr, /has the sha256 [0-9a-f]{64}, kit\.lock says 0{64}\. Nothing was unpacked/);
  assert.ok(!existsSync(join(root, ".kit")));
});

test("scripts/kit says when the version is not released", () => {
  const { status, stderr } = sdkRepository({ version: "9.9.9" }).run(["--driver", "x"]);
  assert.equal(status, 2);
  assert.match(stderr, /answered 404\. Is that version released\?/);
});

test("scripts/kit refuses a lock file that names something else", () => {
  const { status, stderr } = sdkRepository({ version: "../1.2.3" }).run(["--driver", "x"]);
  assert.equal(status, 2);
  assert.match(stderr, /kit\.lock needs/);
});

test("scripts/kit takes a folder instead, but not in CI", () => {
  const { run, fetched } = sdkRepository();
  const folder = smallKit();
  const local = run(["--driver", "x"], { BEEPY_KIT_DIR: folder });
  assert.deepEqual([local.status, local.stdout.trim()], [0, "run --coverage coverage.json --driver x"]);
  assert.match(local.stderr, /not from kit\.lock/);
  assert.equal(run(["--driver", "x"], { BEEPY_KIT_DIR: folder, CI: "true" }).status, 2);
  assert.equal(fetched(), 0);
});

test("scripts/kit hands on the runner's exit code", () => {
  const folder = smallKit();
  writeFileSync(join(folder, "runner/run.mjs"), "process.exit(1);\n");
  assert.equal(sdkRepository().run(["--driver", "x"], { BEEPY_KIT_DIR: folder }).status, 1);
});

test("the state of every release in one list", () => {
  const read = (...args) => {
    const text = args.join(" ");
    if (text.includes("beepy-php")) return { failed: "HTTP 404" };
    if (text.includes("releases?")) return text.includes("beepy-go") ? [] : [{ tag_name: "v0.1.0" }];
    if (text.includes("check-runs")) return { check_runs: [{ name: "Quality", status: "completed", conclusion: "success" }] };
    return text.includes("beepy-python") ? [{ headRefName: "release-please--branches--main", headRefOid: "abc", title: "chore: release 0.2.0", url: "https://example.com/1" }] : [];
  };
  const lines = releaseLines(read);
  assert.equal(lines.length, 6);
  assert.ok(lines.includes('beepy-python: released v0.1.0, next "chore: release 0.2.0", green (1)\n  https://example.com/1'));
  assert.ok(lines.includes("beepy-php: cannot be read (HTTP 404)"));
  assert.ok(lines.includes("beepy-go: released none, no Release PR"));
});

test("a commit without checks, with a red one or an open one is not green", () => {
  const done = (name, conclusion) => ({ name, status: "completed", conclusion });
  assert.match(checksText([]), /^no checks/);
  assert.equal(checksText([done("A", "success"), done("B", "failure")]), "red: B");
  assert.equal(checksText([done("A", "success"), { name: "C", status: "in_progress" }]), "running: C");
});
