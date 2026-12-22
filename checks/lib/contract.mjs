// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Questions the checks ask the published contract.
import { localRefs } from "./json-schema.mjs";

const METHODS = ["get", "put", "post", "delete", "patch"];

/** Wraps a parsed contract. */
export function contractOf(document) {
  const resolveRef = localRefs(document);
  const follow = (schema) => (schema?.$ref === undefined ? schema : follow(resolveRef(schema.$ref)));

  const operations = new Map();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op === undefined) continue;
      if (operations.has(op.operationId)) throw new Error(`operationId ${op.operationId} is in the contract twice`);
      const parameters = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(follow);
      operations.set(op.operationId, { operationId: op.operationId, method: method.toUpperCase(), path, parameters, op });
    }
  }

  /** The parts of a schema that may hold a value other than null: itself, or the forms of its `oneOf`. */
  const forms = (schema) => {
    const s = follow(schema);
    const list = s.oneOf ?? s.anyOf;
    return list === undefined ? [s] : list.flatMap(forms).filter((x) => x.type !== "null");
  };

  /** The one form of a schema that is not null; undefined when there are several (free-form values). */
  const onlyForm = (schema) => {
    const list = forms(schema);
    return list.length === 1 ? list[0] : undefined;
  };

  /** Properties and required names of an object schema, `allOf` joined. Undefined when it has no named properties. */
  const object = (schema) => {
    const s = follow(schema);
    if (s.allOf !== undefined) {
      const parts = s.allOf.map(object);
      return {
        properties: Object.assign({}, ...parts.map((p) => p.properties)),
        required: parts.flatMap((p) => p.required),
      };
    }
    return s.properties === undefined ? undefined : { properties: s.properties, required: s.required ?? [] };
  };

  const isNullable = (schema) => {
    const s = follow(schema);
    return [s.type].flat().includes("null") || (s.oneOf ?? s.anyOf ?? []).some(isNullable);
  };

  /**
   * The schema at a place written as in models.json: `Ask`, `KeyInfo.workspace`, `Problem.errors[]` (one item),
   * `AskAnswer.answers.*` (one entry of a map).
   */
  const schemaAt = (place) => {
    const [name, ...steps] = place.replaceAll("[]", ".[]").split(".");
    let at = document.components.schemas[name];
    for (const step of steps) {
      if (at === undefined) break;
      const s = onlyForm(at);
      if (step === "[]") at = s?.items;
      else if (step === "*") at = s?.additionalProperties;
      else at = object(s ?? {})?.properties[step];
    }
    if (at === undefined) throw new Error(`the contract has no "${place}"`);
    return at;
  };

  return {
    version: document.info.version,
    document,
    operations,
    eventTypes: Object.keys(document.webhooks ?? {}),
    schemas: document.components.schemas,
    resolveRef,
    follow,
    onlyForm,
    object,
    isNullable,
    schemaAt,
  };
}
