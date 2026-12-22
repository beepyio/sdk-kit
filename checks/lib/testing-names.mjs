// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks the names of the test helper: every language has each of them, spelled the way that language writes.
import { isDeepStrictEqual } from "node:util";
import { goName } from "./go-name.mjs";

const LANGUAGES = ["ts", "python", "php", "go", "rust"];
const LARAVEL = ["fake", "assertPostSent", "assertAskSent", "assertNothingSent"];

const isText = (v) => typeof v === "string" && v !== "";
const sameSet = (a, b) => isDeepStrictEqual([...a].sort(), [...b].sort());
const camel = (name) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase());

/** How each language writes a kit name such as `no_answer`. */
const spellings = (name, capitals) => ({ ts: camel(name), python: name, php: camel(name), go: goName(name, capitals), rust: name });

/**
 * A pattern that finds a name of the helper, or a client option, in a text of this SDK. `answer` is not found in
 * `no_answer`.
 */
export function spelled(face, sdk, name) {
  const line = [...face.testing.script, ...face.testing.reads].find((row) => row.name === name);
  const written = line?.[sdk] ?? face.client.options.find((o) => o.name === name)?.[sdk];
  if (!isText(written)) return undefined;
  const [word] = /\w+/.exec(written);
  return new RegExp(`(?<!\\w)${word}(?!\\w)`, "u");
}

/** Everything wrong in the part `testing` of interface.json and in the Laravel facade's checks. */
export function testingFindings(kit) {
  const { interface: face, models, schema } = kit;
  const { testing, laravel } = face;
  const { capitals } = models.languages.go;
  const found = [];
  const say = (where, why) => found.push(`interface.json testing.${where}: ${why}`);
  const needs = (where, names) => {
    for (const l of LANGUAGES) if (!isText(names?.[l])) say(where, `has no name for ${l}`);
  };

  needs("module", testing.module);
  for (const part of ["type", "make", "client"]) needs(`fake.${part}`, testing.fake[part]);
  if (!isText(testing.fake.async_client?.python)) say("fake.async_client", "has no name for python");
  needs("signed_event", testing.signed_event);
  needs("mistake", testing.mistake);

  for (const row of [...testing.script, ...testing.reads]) {
    for (const [l, want] of Object.entries(spellings(row.name, capitals))) {
      const name = row[l]?.replace(/\(\)$/, "");
      if (name !== want) say(row.name, `${l} is ${row[l]}, the rule gives ${want}`);
    }
  }
  for (const type of testing.types) {
    if ((type.languages ?? LANGUAGES).includes("go")) {
      for (const field of type.fields) {
        const go = goName(field.name, capitals);
        if (field.go !== go) say(`${type.name}.${field.name}`, `go is ${field.go}, the rule gives ${go}`);
      }
    }
  }

  const { script_line: script, read_line: read } = schema.$defs;
  if (!sameSet(testing.script.map((r) => r.name), script.properties.script.enum)) say("script", "not the lines a case may write");
  if (!sameSet(testing.reads.map((r) => r.name), read.properties.read.enum)) say("reads", "not what a case may read");

  if (!sameSet(laravel.testing.methods.map((m) => m.name), LARAVEL)) found.push(`interface.json laravel.testing: not the methods ${LARAVEL.join(", ")}`);
  for (const { name, forms } of laravel.testing.methods) {
    const wrong = Object.keys(forms ?? {}).filter((form) => !form.startsWith(`Beepy::${name}(`));
    if (forms === undefined || wrong.length > 0) found.push(`interface.json laravel.testing: ${name} has no form, or one of another name`);
  }
  return found;
}
