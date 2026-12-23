#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Shows where the next release of every SDK repository stands: `node tools/release-all.mjs`. It reads through the GitHub
// CLI, signed in as you, and changes nothing.
import { execFileSync } from "node:child_process";
import { isMain } from "../checks/lib/kit.mjs";

const OWNER = "beepyio";
const REPOSITORIES = ["sdk-kit", "beepy-python", "beepy-php", "beepy-laravel", "beepy-go", "beepy-rust"];
const GOOD = ["success", "skipped", "neutral"];

function gh(...args) {
  try {
    return JSON.parse(execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("the GitHub CLI (gh) is not installed");
    return { failed: String(error.stderr ?? error.message).trim().split("\n")[0] };
  }
}

/** The checks of a commit in a few words. No check at all is not green. */
export function checksText(runs) {
  if (runs.length === 0) return "no checks: start CI on its branch";
  const names = (list) => list.map((r) => r.name).join(", ");
  const bad = runs.filter((r) => r.status === "completed" && !GOOD.includes(r.conclusion));
  const open = runs.filter((r) => r.status !== "completed");
  if (bad.length > 0) return `red: ${names(bad)}`;
  return open.length > 0 ? `running: ${names(open)}` : `green (${runs.length})`;
}

/** One line per repository. `read` runs the GitHub CLI; tests give their own. */
export function releaseLines(read = gh) {
  return REPOSITORIES.map((name) => {
    const repository = `${OWNER}/${name}`;
    const releases = read("api", `repos/${repository}/releases?per_page=1`);
    if (releases.failed !== undefined) return `${name}: cannot be read (${releases.failed})`;
    const last = releases[0]?.tag_name ?? "none";
    const pulls = read("pr", "list", "--repo", repository, "--state", "open", "--json", "headRefName,headRefOid,title,url");
    if (pulls.failed !== undefined) return `${name}: released ${last}, its pull requests cannot be read (${pulls.failed})`;
    const pull = pulls.find((p) => p.headRefName.startsWith("release-please--"));
    if (pull === undefined) return `${name}: released ${last}, no Release PR`;
    const checks = read("api", `repos/${repository}/commits/${pull.headRefOid}/check-runs?per_page=100`);
    const state = checks.failed === undefined ? checksText(checks.check_runs) : `checks cannot be read (${checks.failed})`;
    return `${name}: released ${last}, next "${pull.title}", ${state}\n  ${pull.url}`;
  });
}

if (isMain(import.meta.url)) console.log(releaseLines().join("\n"));
