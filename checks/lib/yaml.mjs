// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Reads the part of YAML the published contract is written in, so the kit needs no package: block mappings and lists,
// plain and quoted scalars, literal blocks (`|`, `|-`) and the empty `[]` and `{}`. Anything else is an error, never a
// guess: a contract written in another style must not be half read.

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** Unquoted text that another YAML reader may take for a yes/no, a number or a time. */
function isAmbiguous(s) {
  return /^(yes|no|on|off|true|false|null)$/i.test(s) || /^\d+([_:]\d+)+$/.test(s) || !Number.isNaN(Number(s));
}

/** Parses a contract file; throws with the line number on anything outside the supported part. */
export function parseYaml(text) {
  const lines = text.split("\n").map((raw, i) => ({ raw, no: i + 1, indent: raw.search(/\S/) }));
  let at = 0;

  const fail = (line, why) => {
    throw new Error(`line ${line.no}: ${why}: ${line.raw.trim().slice(0, 60)}`);
  };
  const isSkipped = (line) => line.indent === -1 || line.raw[line.indent] === "#";
  const peek = () => {
    while (at < lines.length && isSkipped(lines[at])) at += 1;
    return lines[at];
  };

  function scalar(source, line) {
    const s = source.trim();
    if (s === "[]") return [];
    if (s === "{}") return {};
    if (s.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(s)) fail(line, "unsupported quoted text");
      return s.slice(1, -1).replaceAll("''", "'");
    }
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        fail(line, "unsupported quoted text");
      }
    }
    if (/^[[\]{}&*!|>%@`,?]/.test(s) || / #|: |:$/.test(s)) fail(line, "unsupported value");
    if (s === "null" || s === "~") return null;
    if (s === "true") return true;
    if (s === "false") return false;
    if (NUMBER.test(s)) return Number(s);
    if (isAmbiguous(s)) fail(line, "ambiguous value, needs quotes");
    return s;
  }

  function literal(parentIndent, chomp) {
    const body = [];
    let indent = null;
    for (; at < lines.length; at += 1) {
      const line = lines[at];
      if (line.indent === -1) {
        body.push("");
        continue;
      }
      if (line.indent <= parentIndent) break;
      indent ??= line.indent;
      if (line.indent < indent) fail(line, "literal block goes back");
      body.push(line.raw.slice(indent));
    }
    while (body.at(-1) === "") body.pop();
    return body.join("\n") + (chomp ? "" : "\n");
  }

  /** The value after `key:` or `-`, on the same line or in the deeper block below it. */
  function valueAfter(rest, line, indent, listMayAlign) {
    const s = rest.trim();
    at += 1;
    if (s === "|" || s === "|-") return literal(indent, s === "|-");
    if (s !== "") return scalar(s, line);
    const next = peek();
    if (next === undefined) return null;
    if (next.indent > indent) return block(next.indent);
    if (listMayAlign && next.indent === indent && isItem(next)) return block(indent);
    return null;
  }

  const isItem = (line) => /^-( |$)/.test(line.raw.slice(line.indent));

  function block(indent) {
    const first = peek();
    return isItem(first) ? list(indent) : mapping(indent);
  }

  function list(indent) {
    const out = [];
    for (let line = peek(); line !== undefined && line.indent === indent && isItem(line); line = peek()) {
      const rest = line.raw.slice(indent + 1);
      if (/^\s*[^'"\s][^'"]*:( |$)/.test(rest)) fail(line, "unsupported mapping on the line of its dash");
      out.push(valueAfter(rest, line, indent, false));
    }
    const after = peek();
    if (after !== undefined && after.indent > indent) fail(after, "unexpected indent");
    return out;
  }

  function mapping(indent) {
    const out = {};
    for (let line = peek(); line !== undefined && line.indent === indent; line = peek()) {
      const m = /^('(?:[^']|'')*'|[^\s'"#:[\]{}&*!|>%@`,?-][^:#]*?):(?: (.*))?$/.exec(line.raw.slice(indent));
      if (m === null) {
        if (isItem(line)) break;
        fail(line, "not a key");
      }
      const key = m[1].startsWith("'") ? m[1].slice(1, -1).replaceAll("''", "'") : m[1];
      if (Object.hasOwn(out, key)) fail(line, "key written twice");
      out[key] = valueAfter(m[2] ?? "", line, indent, true);
    }
    const after = peek();
    if (after !== undefined && after.indent > indent) fail(after, "unexpected indent");
    return out;
  }

  const start = peek();
  if (start === undefined) return null;
  if (start.indent !== 0) fail(start, "unexpected indent");
  const value = block(0);
  const rest = peek();
  if (rest !== undefined) fail(rest, "unexpected line");
  return value;
}
