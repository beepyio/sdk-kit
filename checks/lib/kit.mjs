// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Reads the kit's files once, for both checks.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { contractOf } from "./contract.mjs";
import { parseYaml } from "./yaml.mjs";

/** The kit's own folder. */
export const KIT_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** True when the module at `url` is the one Node was started with (`import.meta.main` needs a newer Node than 22). */
export function isMain(url) {
  const started = process.argv[1];
  return started !== undefined && realpathSync(started) === fileURLToPath(url);
}

/** The path of `file` inside `root`, with "/" on every system. */
export const pathIn = (root, file) => relative(root, file).replaceAll(sep, "/");

function jsonFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

/** Every `{"fixture": "<name>"}` inside a value. */
export function fixtureNames(value) {
  if (Array.isArray(value)) return value.flatMap(fixtureNames);
  if (value === null || typeof value !== "object") return [];
  const own = typeof value.fixture === "string" ? [value.fixture] : [];
  return [...own, ...Object.values(value).flatMap(fixtureNames)];
}

/** The calls of a case or a vector: its steps, or the case itself when it has none. */
export const stepsOf = (item) => item.steps ?? [item];

/** Loads the kit at `root`. A file that is not JSON is an error with its path. */
export function loadKit(root = KIT_ROOT) {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const json = (path) => {
    try {
      return JSON.parse(read(path));
    } catch (error) {
      throw new Error(`${path}: ${error.message}`);
    }
  };
  const all = (dir) =>
    jsonFiles(join(root, dir)).map((file) => {
      const path = pathIn(root, file);
      return { path, data: json(path) };
    });

  const contractText = read("contract/public.v1.yaml");
  const vectorsPath = "webhook/vectors.json";
  return {
    root,
    version: read("VERSION").trim(),
    contract: contractOf(parseYaml(contractText)),
    contractSha256: createHash("sha256").update(contractText).digest("hex"),
    source: json("contract/SOURCE.json"),
    interface: json("interface/interface.json"),
    leftOut: json("interface/left-out.json").left_out,
    models: json("interface/models.json"),
    schema: JSON.parse(readFileSync(new URL("../case.schema.json", import.meta.url), "utf8")),
    cases: all("cases"),
    fixtures: all("fixtures").map((f) => ({ ...f, name: f.path.slice("fixtures/".length, -".json".length) })),
    vectors: existsSync(join(root, vectorsPath)) ? json(vectorsPath) : { vectors: [] },
  };
}
