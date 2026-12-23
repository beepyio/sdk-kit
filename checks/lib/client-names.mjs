// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Checks the public names that no operation of the contract gives: packages, client, options, errors, the raw call's types
// and the Laravel package.
import { isDeepStrictEqual } from "node:util";
import { goName } from "./go-name.mjs";

const FOUR = ["python", "php", "go", "rust"];
const ALL = ["ts", ...FOUR];
/** What the SDKs have and the live TypeScript SDK does not. */
const NOT_IN_TS = ["from_env", "webhook"];

/** The option types a language must name, by what they are for. */
const OPTION_TYPES = { go: ["client", "call", "webhook"], rust: ["client_builder"] };

const isText = (v) => typeof v === "string" && v !== "";
const sameSet = (a, b) => isDeepStrictEqual([...a].sort(), [...b].sort());

/** `*beepy.APIError` → `APIError`, `WithTimeout(time.Duration)` → `WithTimeout`. */
const bare = (name) => name.replace(/^\*?(beepy\.)?/, "").replace(/\(.*$/, "");

/** The Go names that stand beside the types and constants of models.json in the one package `beepy`. */
export function goClientNames(face) {
  const { client, errors, options, option_types: optionTypes, ops } = face;
  const verify = ops.find((o) => o.op === "webhook.verify");
  const named = [
    client.type.go,
    client.make.go,
    client.from_env.go,
    ...client.resources.map((r) => r.go_type),
    ...client.options.map((o) => o.go).filter((n) => n !== "first argument"),
    ...errors.types.map((e) => e.go),
    ...Object.values(options).map((o) => o.go),
    ...Object.values(optionTypes?.go ?? {}),
  ];
  const tolerance = /With\w+/.exec(verify?.constructor.find((a) => a.name === "tolerance")?.names?.go ?? "")?.[0];
  return [...named.filter(isText).map(bare), "NewWebhook", ...(tolerance === undefined ? [] : [tolerance])];
}

/** Everything wrong in the client, option, error and Laravel names. */
export function clientFindings(kit) {
  const { interface: face, models, schema } = kit;
  const { client, errors, laravel } = face;
  const { capitals } = models.languages.go;
  const found = [];
  const needs = (where, names, languages) => {
    for (const l of languages) if (!isText(names?.[l])) found.push(`interface.json ${where}: has no name for ${l}`);
  };

  for (const l of [...ALL, "laravel"]) {
    const row = face.packages[l];
    if (!isText(row?.package) || !isText(row?.import)) found.push(`interface.json packages: ${l} needs a package and an import`);
  }
  needs("client.type", client.type, ALL);
  needs("client.make", client.make, ALL);
  needs("client.from_env", client.from_env, FOUR);
  for (const n of ["type", "import", "make", "from_env", "block"]) if (!isText(client.async?.python?.[n])) found.push(`interface.json client.async: python has no ${n}`);

  const used = new Set(face.ops.filter((o) => o.op.includes(".") && o.operations.length > 0).map((o) => o.op.split(".")[0]));
  if (!sameSet(client.resources.map((r) => r.name), used)) found.push("interface.json client.resources: not the resources of the ops");
  for (const row of client.resources) {
    const where = `client.resources ${row.name}`;
    needs(where, row, ALL);
    const go = goName(row.name, capitals);
    if (row.go !== go || row.go_type !== `${go}Service`) found.push(`interface.json ${where}: go must be ${go} of type ${go}Service`);
    if (row.rust_type !== `beepy::resources::${go}`) found.push(`interface.json ${where}: rust_type must be beepy::resources::${go}`);
    for (const { op, names } of face.ops.filter((o) => o.op.startsWith(`${row.name}.`))) {
      if (names.go?.access[0] !== row.go) found.push(`interface.json ${op}: go does not start at ${row.go}`);
    }
  }

  const inCases = Object.keys(schema.$defs.client.properties).map((n) => n.replace(/_s$/, ""));
  const names = client.options.map((o) => o.name);
  for (const n of inCases) if (!names.includes(n)) found.push(`interface.json client.options: a case may set ${n}, which is no option`);
  for (const option of client.options) {
    // Only Go and TypeScript take an HTTP client; the others say so with null.
    const languages = option.name === "http_client" ? ["ts", "go"] : ALL;
    needs(`client.options ${option.name}`, option, languages);
    if (option.required !== true && !("default" in option) && !("default_s" in option)) {
      found.push(`interface.json client.options ${option.name}: says no default`);
    }
  }
  for (const [name, option] of Object.entries(face.options)) needs(`options ${name}`, option, FOUR);

  for (const [l, uses] of Object.entries(OPTION_TYPES)) {
    for (const use of uses) if (!isText(face.option_types?.[l]?.[use])) found.push(`interface.json option_types: ${l} has no name for ${use}`);
  }
  const builder = face.option_types?.rust?.client_builder;
  if (isText(builder) && !/^beepy::[A-Z]\w+$/.test(builder)) found.push(`interface.json option_types: ${builder} is not a type at the root of beepy`);

  const verify = face.ops.find((o) => o.op === "webhook.verify");
  needs("webhook.verify tolerance", verify?.constructor.find((a) => a.name === "tolerance")?.names, FOUR);

  needs("errors.base", errors.base, ALL);
  const forms = schema.$defs.error.oneOf.map((form) => form.properties);
  if (!sameSet(errors.types.map((e) => e.type), forms.map((f) => f.type.const))) {
    found.push("interface.json errors: not the types a case may expect");
  }
  for (const error of errors.types) {
    const where = `errors ${error.type}`;
    needs(where, error, NOT_IN_TS.includes(error.type) ? FOUR : ALL);
    const form = forms.find((f) => f.type.const === error.type) ?? {};
    const fields = error.fields.map((f) => f.name);
    for (const n of Object.keys(form)) if (n !== "type" && !fields.includes(n)) found.push(`interface.json ${where}: has no field ${n}`);
    for (const field of error.fields) {
      const go = goName(field.name, capitals);
      if (field.go !== go) found.push(`interface.json ${where}.${field.name}: go is ${field.go}, the rule gives ${go}`);
      if (field.values !== undefined && !sameSet(field.values, form[field.name]?.enum ?? [])) {
        found.push(`interface.json ${where}.${field.name}: its values are not those a case may expect`);
      }
    }
  }

  for (const row of laravel.classes) if (!row.name.startsWith("Beepy\\Laravel\\")) found.push(`interface.json laravel: ${row.name} is outside Beepy\\Laravel`);
  const facade = laravel.classes.find((c) => c.alias === "Beepy");
  if (!sameSet(facade?.methods ?? [], [...client.resources.map((r) => r.name), "request"])) {
    found.push("interface.json laravel: the facade does not forward to every resource and to request");
  }
  const message = laravel.classes.find((c) => c.make !== undefined)?.methods ?? [];
  const camel = (n) => n.replace(/_(\w)/g, (_, c) => c.toUpperCase());
  const create = face.ops.find((o) => o.op === "posts.create").arguments[0].optional;
  for (const n of create) {
    const method = n === "channel_id" ? "channel" : camel(n);
    if (!message.includes(method)) found.push(`interface.json laravel: BeepyMessage has no ${method}() for ${n}`);
  }
  for (const option of names.filter((n) => !["user_agent", "on_retry", "http_client"].includes(n))) {
    if (!laravel.config.keys.some((k) => k.name === option)) found.push(`interface.json laravel: the config has no ${option}`);
  }

  const request = face.ops.find((o) => o.op === "request");
  const raw = (type, name) => [...models.request.types, ...models.ours].find((t) => t.name === type)?.fields.find((f) => f.name === name)?.types;
  for (const n of ["query", "json"]) {
    needs(`request ${n}`, request?.arguments.find((a) => a.name === n)?.types, ["python", "php"]);
    needs(`RawRequest.${n} in models.json`, raw("RawRequest", n), ["go", "rust"]);
  }
  for (const n of ["headers", "json"]) needs(`RawResponse.${n} in models.json`, raw("RawResponse", n), FOUR);
  return found;
}
