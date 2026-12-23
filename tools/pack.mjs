#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Builds what a kit release ships from the last commit: `node tools/pack.mjs [<folder>]`, by default into release/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { isMain, KIT_ROOT } from "../checks/lib/kit.mjs";

/** Writes `sdk-kit-<version>.tar.gz` and its `.sha256` into `folder`. `.gitattributes` says what stays out. */
export function pack({ root, folder }) {
  const git = (...args) => execFileSync("git", args, { cwd: root, maxBuffer: 64_000_000 });
  const version = git("show", "HEAD:VERSION").toString().trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`VERSION holds "${version}", which is not a version`);
  const changed = git("status", "--porcelain").toString().trim();
  if (changed !== "") throw new Error(`there are changes outside of the last commit:\n${changed}`);
  const file = `sdk-kit-${version}.tar.gz`;
  const bytes = gzipSync(git("archive", "--format=tar", `--prefix=sdk-kit-${version}/`, "HEAD"), { level: 9 });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, file), bytes);
  writeFileSync(join(folder, `${file}.sha256`), `${sha256}  ${file}\n`);
  return { version, file, sha256, bytes: bytes.length };
}

if (isMain(import.meta.url)) {
  const folder = resolve(process.argv[2] ?? join(KIT_ROOT, "release"));
  const { version, file, sha256, bytes } = pack({ root: KIT_ROOT, folder });
  console.log(`sdk-kit ${version}: ${join(folder, file)}, ${bytes} bytes\nsha256 ${sha256}`);
}
