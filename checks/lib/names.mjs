// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Compares interface.json, left-out.json and models.json with the contract and with the naming rules, so a name or a
// field that is wrong in the kit is found here and not in five SDKs.
import { isDeepStrictEqual } from "node:util";
import { clientFindings, goClientNames } from "./client-names.mjs";
import { capital, goName } from "./go-name.mjs";
import { testingFindings } from "./testing-names.mjs";

const LANGUAGES = ["ts", "python", "php", "go", "rust"];
const WRITE_KEY = "Idempotency-Key";

const sameSet = (a, b) => isDeepStrictEqual([...a].sort(), [...b].sort());
const difference = (have, want) => {
  const missing = want.filter((x) => !have.includes(x));
  const extra = have.filter((x) => !want.includes(x));
  return [missing.length > 0 ? `missing ${missing.join(", ")}` : "", extra.length > 0 ? `too many ${extra.join(", ")}` : ""]
    .filter((s) => s !== "")
    .join("; ");
};

function modelFindings(kit) {
  const { contract, models } = kit;
  const found = [];
  const { capitals } = models.languages.go;
  const renames = models.languages.rust.field_renames;
  const places = (type) => [type.contract ?? []].flat();

  const nameAt = new Map();
  for (const type of [...models.returned, ...models.request.types, ...models.lists]) {
    if (type.name === "Page") continue;
    for (const place of places(type)) nameAt.set(place, type.name);
  }

  /** The type of a schema in the kit's words; throws when the contract holds an object nobody has named. */
  const typeOf = (schema, place) => {
    if (schema.$ref !== undefined) {
      const name = schema.$ref.split("/").at(-1);
      return nameAt.get(name) ?? typeOf(contract.follow(schema), name);
    }
    const named = nameAt.get(place);
    if (named !== undefined) return named;
    if (schema.oneOf !== undefined) {
      const forms = schema.oneOf.filter((s) => s.type !== "null");
      return forms.length === 1 ? typeOf(forms[0], place) : "any";
    }
    const type = [schema.type].flat().find((t) => t !== "null");
    if (type === "array") return `${typeOf(schema.items, `${place}[]`)}[]`;
    if (type !== "object") return type;
    if (schema.properties !== undefined) throw new Error(`${place} has no type name in models.json`);
    const entry = schema.additionalProperties;
    return entry === undefined || entry === true ? "map<any>" : `map<${typeOf(entry, `${place}.*`)}>`;
  };

  const compare = (type, field, key, want) => {
    if (field[key] !== want) found.push(`models.json ${type.name}.${field.name}: ${key} is ${field[key]}, the contract gives ${want}`);
  };

  const checkFields = (type, properties, required, isRequest, place) => {
    const offered = Object.keys(properties).filter((k) => !(type.not_offered ?? []).includes(k));
    const wrong = difference(type.fields.map((f) => f.name), offered);
    if (wrong !== "") found.push(`models.json ${type.name} (${place}): ${wrong}`);
    for (const field of type.fields) {
      const schema = properties[field.name];
      if (schema === undefined) continue;
      try {
        compare(type, field, "type", typeOf(schema, `${place}.${field.name}`));
      } catch (error) {
        found.push(`models.json ${type.name}.${field.name}: ${error.message}`);
      }
      const must = required.includes(field.name);
      if (isRequest) {
        compare(type, field, "required", must);
        const s = contract.onlyForm(schema);
        const zeroCounts = s?.type === "integer" && (s.minimum ?? 0) <= 0;
        compare(type, field, "go_type", zeroCounts && type.contract !== undefined && !type.name.endsWith("Params") ? "*int" : undefined);
      } else {
        compare(type, field, "optional", !must || contract.isNullable(schema));
      }
    }
  };

  for (const type of models.returned) {
    for (const place of places(type)) {
      if (type.name === "Page") {
        const page = contract.object(contract.schemaAt(place));
        const names = type.fields.map((f) => f.name);
        if (!sameSet(names, Object.keys(page.properties))) found.push(`models.json Page: the fields differ from ${place}`);
        const item = typeOf(page.properties.data, `${place}.data`);
        if (!models.returned.some((t) => `${t.name}[]` === item)) found.push(`models.json Page: ${place} holds ${item}`);
        continue;
      }
      const { properties, required } = contract.object(contract.onlyForm(contract.schemaAt(place)));
      checkFields(type, properties, required, false, place);
    }
  }
  for (const type of models.request.types) {
    for (const place of places(type)) {
      const operation = contract.operations.get(place);
      if (operation === undefined) {
        const { properties, required } = contract.object(contract.schemaAt(place));
        checkFields(type, properties, required, true, place);
      } else {
        const query = operation.parameters.filter((p) => p.in === "query");
        checkFields(type, Object.fromEntries(query.map((p) => [p.name, p.schema])), [], true, place);
      }
    }
  }

  const types = [...models.returned, ...models.request.types, ...models.ours];
  for (const type of types) {
    for (const field of type.fields) {
      const inGo = (type.languages ?? ["go"]).includes("go");
      const go = inGo ? goName(field.name, capitals) : undefined;
      if (field.go !== go) found.push(`models.json ${type.name}.${field.name}: go is ${field.go}, the rule gives ${go}`);
      const rust = renames[field.name] ?? field.name;
      if (field.rust !== rust) found.push(`models.json ${type.name}.${field.name}: rust is ${field.rust}, the rule gives ${rust}`);
    }
  }

  // A type that is sent and returned is one struct in Go, so it says how a missing value reads there.
  const typeNamed = (text) => models.returned.find((t) => t.name === text.replace(/^map<(.+)>$/, "$1").replace("[]", ""));
  const alsoSent = new Set();
  const follow = (fields) => {
    for (const field of fields) {
      const type = typeNamed(field.type);
      if (type === undefined || alsoSent.has(type)) continue;
      alsoSent.add(type);
      follow(type.fields);
    }
  };
  for (const type of models.request.types) follow(type.fields);
  for (const type of models.returned) {
    const allowed = alsoSent.has(type) ? ["plain", "pointer"] : [undefined];
    if (!allowed.includes(type.go_optional)) {
      found.push(`models.json ${type.name}: go_optional is ${type.go_optional}, it is ${alsoSent.has(type) ? "sent too, so plain or pointer" : "never sent, so not given"}`);
    }
  }
  const { written } = models.returned.find((t) => t.name === "Page") ?? {};
  if (written?.go !== "Page[Post]" || written.rust !== "Page<Post>") found.push("models.json Page: does not say how it is written in go and rust");

  const goNames = [...types.map((t) => t.name), ...models.lists.map((l) => l.name), ...goClientNames(kit.interface)];
  for (const list of models.lists) {
    if (list.contract !== null) {
      const values = contract.onlyForm(contract.schemaAt(list.contract)).enum;
      const wrong = difference(list.values.map((v) => v.value), values);
      if (wrong !== "") found.push(`models.json list ${list.name}: ${wrong}`);
    }
    for (const { value, go, rust } of list.values) {
      const plain = value.split("_").map(capital).join("");
      if (go !== list.name + goName(value, capitals)) found.push(`models.json list ${list.name}: go constant ${go} for "${value}"`);
      if (rust !== plain) found.push(`models.json list ${list.name}: rust variant ${rust} for "${value}"`);
      goNames.push(go);
    }
  }
  const twice = goNames.filter((n, i) => goNames.indexOf(n) !== i);
  if (twice.length > 0) found.push(`models.json: the same name twice: ${[...new Set(twice)].join(", ")}`);
  return found;
}

function returnFinding(kit, op) {
  const { contract, models } = kit;
  const type = op.returns.type;
  const returned = models.returned.find((t) => t.name === type);
  // What the SDKs make themselves is in no answer.
  if (type === null || models.ours.some((t) => t.name === type)) return null;
  const { responses } = contract.operations.get(op.operations[0].operationId).op;
  const answers = Object.entries(responses)
    .filter(([status]) => /^2\d\d$/.test(status))
    .flatMap(([, r]) => Object.values(contract.follow(r).content ?? {}))
    .map((c) => c.schema.$ref?.split("/").at(-1));
  const places = [returned?.contract].flat();
  return answers.length > 0 && answers.every((a) => places.includes(a)) ? null : `returns ${type}, the contract gives ${answers.join(", ")}`;
}

function operationFindings(kit) {
  const { contract, interface: face, models } = kit;
  const found = [];
  const known = [...models.returned, ...models.ours, ...face.testing.types].map((t) => t.name).concat("boolean");
  const names = face.ops.map((o) => o.op);
  if (new Set(names).size !== names.length) found.push("interface.json: an op is there twice");

  for (const op of face.ops) {
    const say = (why) => found.push(`interface.json ${op.op}: ${why}`);
    for (const language of LANGUAGES) {
      const name = op.names[language];
      if (typeof name?.signature !== "string" || !Array.isArray(name.access)) say(`has no name for ${language}`);
    }
    const extra = Object.keys(op.names).filter((l) => !LANGUAGES.includes(l));
    if (extra.length > 0) say(`names an unknown language: ${extra.join(", ")}`);
    if (op.returns.type !== null && !known.includes(op.returns.type)) say(`returns an unknown type ${op.returns.type}`);
    for (const option of op.options) if (face.options[option] === undefined) say(`unknown option ${option}`);
    if (op.operations === "any" || op.operations.length === 0) continue;

    let exists = true;
    for (const { operationId, method, path } of op.operations) {
      const real = contract.operations.get(operationId);
      if (real === undefined || real.method !== method || real.path !== path) {
        say(`the contract has no ${operationId} at ${method} ${path}`);
        exists = false;
      }
    }
    if (!exists) continue;

    const wrongReturn = returnFinding(kit, op);
    if (wrongReturn !== null) say(wrongReturn);

    const { parameters, op: operation } = contract.operations.get(op.operations[0].operationId);
    const notOffered = (place) => (op.not_offered ?? []).filter((n) => n.in === place).map((n) => n.name);
    const inPlace = (place) => op.arguments.filter((a) => a.in === place);
    const named = (place) => parameters.filter((p) => p.in === place).map((p) => p.name);

    if (!sameSet(inPlace("path").map((a) => a.name), named("path"))) say("its path arguments differ from the contract");
    const takesKey = named("header").includes(WRITE_KEY);
    if (takesKey !== op.options.includes("idempotency_key")) say(`idempotency_key does not fit the contract`);

    const json = operation.requestBody?.content["application/json"]?.schema;
    const bodySchema = json === undefined ? [] : Object.keys(contract.object(json).properties);
    for (const [place, all] of [["query", named("query")], ["body", bodySchema]]) {
      const [argument] = inPlace(place);
      if (argument !== undefined) {
        const type = models.request.types.find((t) => t.name === argument.type);
        const list = (required) => (type?.fields ?? []).filter((f) => f.required === required).map((f) => f.name);
        if (!isDeepStrictEqual(argument.required, list(true)) || !isDeepStrictEqual(argument.optional, list(false))) {
          say(`its ${place} differs from ${argument.type} in models.json`);
        }
      }
      // The empty update and the plain-text form's query are not described field by field.
      if (op.op === "runs.heartbeat" && place === "body") continue;
      if (op.op === "posts.create" && place === "query") continue;
      const wrong = difference([...(argument?.required ?? []), ...(argument?.optional ?? []), ...notOffered(place)], all);
      if (wrong !== "") say(`${place}: ${wrong}`);
    }
  }

  for (const row of kit.leftOut) {
    const real = contract.operations.get(row.operationId);
    if (real === undefined || real.method !== row.method || real.path !== row.path) {
      found.push(`left-out.json: the contract has no ${row.operationId} at ${row.method} ${row.path}`);
    }
  }
  return found;
}

/** Everything in the three names files that does not fit the contract, the naming rules or each other. */
export function nameFindings(kit) {
  return [...modelFindings(kit), ...operationFindings(kit), ...clientFindings(kit), ...testingFindings(kit)];
}
