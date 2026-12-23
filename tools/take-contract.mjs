#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Takes a newer copy of the published contract into the kit, only when the guard finds nothing but additions.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compareContracts, reportOf } from "../checks/contract.mjs";
import { isMain, KIT_ROOT } from "../checks/lib/kit.mjs";
import { parseYaml } from "../checks/lib/yaml.mjs";

const USAGE = `node tools/take-contract.mjs <file> --commit <sha> [--accept "<a line the guard refused>"]…

  --commit  the commit of the repository in contract/SOURCE.json that the file was read at
  --accept  take the contract although the guard refused this line; a person's decision, never a workflow's`;

/**
 * Compares `text` with the contract of the kit at `root` and, when nothing stands against it, writes it with its
 * source. Returns `state` (same, refused or taken) and the report.
 */
export function takeContract({ root, text, commit, accept = [], now = new Date() }) {
  const at = (path) => join(root, path);
  const current = readFileSync(at("contract/public.v1.yaml"), "utf8");
  if (text === current) return { state: "same", report: "The kit has this contract already." };
  const { reserved_names: reserved } = JSON.parse(readFileSync(at("interface/models.json"), "utf8"));
  const result = compareContracts(parseYaml(current), parseYaml(text), reserved);
  const unknown = accept.filter((line) => !result.breaking.includes(line));
  if (unknown.length > 0) throw new Error(`the guard did not refuse this: ${unknown.join("; ")}`);
  const report = reportOf(result);
  if (result.breaking.some((line) => !accept.includes(line))) return { state: "refused", report };

  const source = JSON.parse(readFileSync(at("contract/SOURCE.json"), "utf8"));
  const next = {
    ...source,
    commit,
    read_at: now.toISOString().replace(/\.\d+Z$/, "Z"),
    sha256: createHash("sha256").update(text).digest("hex"),
    contract_version: result.to,
  };
  writeFileSync(at("contract/public.v1.yaml"), text);
  writeFileSync(at("contract/SOURCE.json"), `${JSON.stringify(next, null, 2)}\n`);
  return { state: "taken", report };
}

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { commit: { type: "string" }, accept: { type: "string", multiple: true } },
  });
  if (positionals.length !== 1 || !/^[0-9a-f]{40}$/.test(values.commit ?? "")) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    const text = readFileSync(positionals[0], "utf8");
    const { state, report } = takeContract({ root: KIT_ROOT, text, commit: values.commit, accept: values.accept });
    console.log(report);
    process.exitCode = state === "refused" ? 1 : 0;
  }
}
