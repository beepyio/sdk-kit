// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Takes the steps out of the workflow files and runs them here: against a made-up GitHub CLI and a git remote in a folder.
// What only GitHub can show (triggers, permissions, approvals) is not tested.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { KIT_ROOT } from "../../checks/lib/kit.mjs";

export const KIT = ".github/workflows";
export const TEMPLATES = "templates/workflows";
export const read = (path) => readFileSync(join(KIT_ROOT, path), "utf8");

/** The text of one job. */
export function jobOf(path, job) {
  const found = new RegExp(`\\n  ${job}:\\n[\\s\\S]*?(?=\\n  [a-z][a-z-]*:\\n|$(?![\\s\\S]))`).exec(read(path));
  assert.ok(found, `${path} has no job ${job}`);
  return found[0];
}

/** The script of a step, found by a text in it before its `run`. */
export function scriptOf(path, job, mark) {
  const lines = jobOf(path, job).split("\n");
  const start = lines.findIndex((l) => l.includes(mark));
  assert.notEqual(start, -1, `${path} ${job} has no step with ${mark}`);
  const run = lines.findIndex((l, i) => i >= start && /^\s+run: \|$/.test(l));
  const indent = lines[run].search(/\S/) + 2;
  const end = lines.findIndex((l, i) => i > run && l.trim() !== "" && l.search(/\S/) < indent);
  return lines.slice(run + 1, end === -1 ? undefined : end).map((l) => l.slice(indent)).join("\n");
}

export const base = mkdtempSync(join(tmpdir(), "beepy-kit-workflows-"));
after(() => rmSync(base, { recursive: true, force: true }));
/** For a group of tests that run steps: several at a time, and none on Windows, where these jobs never run. */
export const steps = { concurrency: 4, skip: process.platform === "win32" ? "the steps run on Linux" : false };
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
let folders = 0;
export const newFolder = () => {
  const folder = join(base, String((folders += 1)));
  mkdirSync(folder);
  return folder;
};

/** A GitHub CLI and a curl that answer from a table: the start of a command → its output, or null for a failure. */
const FAKE_GH = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, args.join(" ") + "\\n");
const text = args.join(" ");
const table = JSON.parse(process.env.FAKE_GH);
const key = Object.keys(table).filter((k) => text.startsWith(k)).sort((a, b) => b.length - a.length)[0];
if (key === undefined || table[key] === null) { console.error("HTTP 404: " + text); process.exit(1); }
const filter = args[args.indexOf("--jq") + 1];
const out = typeof table[key] === "string" ? table[key] : JSON.stringify(table[key]);
process.stdout.write(args.includes("--jq") ? execFileSync("jq", ["-r", filter], { input: out }) : out);
`;
const FAKE_CURL = `#!/usr/bin/env node
const { copyFileSync, existsSync } = require("node:fs");
const { basename, join } = require("node:path");
const args = process.argv.slice(2);
const from = join(process.env.FAKE_FILES, basename(args.at(-1)));
if (!existsSync(from)) process.exit(22);
copyFileSync(from, args[args.indexOf("-o") + 1]);
`;

export async function runStep(script, { cwd, gh = {}, env = {}, served = "/none" }) {
  const folder = newFolder();
  for (const [name, text] of [["gh", FAKE_GH], ["curl", FAKE_CURL]]) {
    writeFileSync(join(folder, name), text);
    chmodSync(join(folder, name), 0o755);
  }
  for (const name of ["output", "summary", "log"]) writeFileSync(join(folder, name), "");
  const child = spawn("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PATH: `${folder}:${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GITHUB_REPOSITORY: "beepyio/example",
      GITHUB_OUTPUT: join(folder, "output"),
      GITHUB_STEP_SUMMARY: join(folder, "summary"),
      RUNNER_TEMP: folder,
      FAKE_LOG: join(folder, "log"),
      FAKE_GH: JSON.stringify(gh),
      FAKE_FILES: served,
      ...env,
    },
  });
  let written = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part) => (written += part));
  const status = await new Promise((resolve, reject) => child.once("error", reject).once("close", resolve));
  const text = (name) => readFileSync(join(folder, name), "utf8").trim();
  const outputs = Object.fromEntries(text("output").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { status, text: written, outputs, calls: text("log").split("\n").filter(Boolean), folder };
}

export const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Kit", "-c", "user.email=kit@example.com", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/** A repository with `files` on main, and its remote. */
export function repository(content) {
  const remote = newFolder();
  git(remote, "init", "-q", "--bare", "-b", "main");
  const root = newFolder();
  git(root, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(content)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "first");
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "-q", "origin", "main");
  git(root, "fetch", "-q");
  return { root, remote, head: () => git(root, "rev-parse", "HEAD") };
}
