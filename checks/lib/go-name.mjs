// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Joystery Ltd
export const capital = (s) => s.slice(0, 1).toUpperCase() + s.slice(1);

/** `channel_id` → `ChannelID`: each part starts with a capital, the listed parts are all capitals. */
export function goName(field, capitals) {
  return field.split("_").map((p) => (capitals.includes(p) ? p.toUpperCase() : capital(p))).join("");
}
