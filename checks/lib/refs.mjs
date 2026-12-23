// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// `{"result_of": 2, "field": "id"}` in a case stands for a value that an earlier step returned.

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const isRef = (v) => isObject(v) && Object.hasOwn(v, "result_of");

/** Every reference inside a value. */
export function refsIn(value) {
  if (isRef(value)) return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(refsIn);
}

/** What is wrong with the references of step `n` (counted from 1): each must name an earlier step. */
export const refFindings = (value, n) =>
  refsIn(value).flatMap((ref) => {
    const { result_of: of, field, ...more } = ref;
    if (Object.keys(more).length > 0 || (field !== undefined && typeof field !== "string")) return [`${JSON.stringify(ref)} is no reference`];
    return Number.isInteger(of) && of >= 1 && of < n ? [] : [`step ${n} refers to ${JSON.stringify(of)}, which is no earlier step`];
  });

/** The first reference inside a value that finds nothing, because its step failed or returned something else. */
export const lostRef = (value, results) => refsIn(value).find((ref) => (filled(ref, results) ?? null) === null);

/** The value with each reference replaced. `results[0]` is what step 1 returned; what is not there becomes undefined. */
export function filled(value, results) {
  if (isRef(value)) {
    const path = value.field?.split(".") ?? [];
    return path.reduce((at, name) => at?.[name], results[value.result_of - 1]);
  }
  if (Array.isArray(value)) return value.map((v) => filled(v, results));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([name, v]) => [name, filled(v, results)]));
}
