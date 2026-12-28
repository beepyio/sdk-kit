// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
// Runs a driver as a program of its own and exchanges one line for one line with it.
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

/** How long a driver whose input is closed may take to end before the closed input itself is the fault. */
const END_MS = 1_000;

/** The driver broke the protocol: it ended, was too slow, or wrote something that is no answer. */
export class DriverBroken extends Error {}

const cut = (text) => (text.length > 200 ? `${text.slice(0, 200)}…` : text);

/** JSON on one line for every reader: some also end a line at U+2028 and U+2029, which JSON may hold as they are. */
const oneLine = (message) => JSON.stringify(message).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

/**
 * Starts `command` in a shell. `ask(message, limitMs)` sends one line and resolves with the answer; after a
 * DriverBroken the process is stopped and must not be used again.
 */
export function startDriver(command, env) {
  // A group of its own, so that stopping it also stops what the shell started. Windows has none: taskkill /t does it there.
  const grouped = process.platform !== "win32";
  const child = spawn(command, { shell: true, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env }, detached: grouped });
  let waiting = null;
  let broken = null;
  let closing = false;

  const exited = new Promise((resolve) => {
    child.once("close", resolve);
    child.once("error", resolve);
  });

  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    try {
      if (grouped) process.kill(-child.pid, "SIGKILL");
      else spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } catch {
      // It ended by itself in the meantime.
    }
  };

  const fail = (why) => {
    broken ??= new DriverBroken(why);
    stop();
    waiting?.reject(broken);
    waiting = null;
  };

  // A driver that ends at once closes its input first, and the exit code says more: wait a moment for it.
  let inputClosed;
  child.stdin.on("error", () => {
    inputClosed ??= setTimeout(() => fail("the driver closed its standard input"), END_MS);
  });
  child.once("error", (error) => fail(`the driver did not start: ${error.message}`));
  child.once("close", (code, signal) => {
    clearTimeout(inputClosed);
    if (!closing || code !== 0) fail(`the driver ended (${signal ?? `exit code ${code}`})`);
  });

  createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
    if (waiting === null) {
      fail(`the driver wrote a line nobody asked for: ${cut(line)}`);
      return;
    }
    let answer;
    try {
      answer = JSON.parse(line);
    } catch {
      answer = null;
    }
    if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
      fail(`the driver wrote a line that is no JSON object: ${cut(line)}`);
      return;
    }
    waiting.resolve(answer);
    waiting = null;
  });

  return {
    ask(message, limitMs) {
      if (broken !== null) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail(`the driver did not answer within ${limitMs / 1000} s`), limitMs);
        const settle = (then) => (value) => {
          clearTimeout(timer);
          then(value);
        };
        waiting = { resolve: settle(resolve), reject: settle(reject) };
        child.stdin.write(`${oneLine(message)}\n`);
      });
    },
    /** Closes the driver's standard input, waits for its end, and returns what was wrong, or null. */
    async close(limitMs) {
      closing = true;
      child.stdin.end();
      const timer = setTimeout(() => fail(`the driver did not end within ${limitMs / 1000} s after its standard input closed`), limitMs);
      await exited;
      clearTimeout(timer);
      return broken?.message ?? null;
    },
  };
}
