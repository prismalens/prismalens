// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, mkdtempSync, readFileSync, rmSync, unwatchFile } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { eventLine, readCommands, highestId, startSmokeControl } from "./smoke-control.js";

describe("smoke control", () => {
 it("encodes event metadata and a newline", () => expect(eventLine({ kind: "connected", url: "http://h:1" }, 5, 7)).toBe('{"at":5,"pid":7,"kind":"connected","url":"http://h:1"}\n'));
 it("accepts a stream command", () => expect(readCommands('{"id":3,"op":"stream"}', 0)).toEqual([{ id: 3, op: "stream" }]));
 it("reports a missing dialog and accepts an open dialog answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-control-"));
  const commands = join(dir, "commands.jsonl");
  const events = join(dir, "events.jsonl");
  try {
   const control = startSmokeControl(dir, async () => null);
   const answer = control.ask({ message: "Question", detail: "", buttons: ["OK"] });
   appendFileSync(commands, '{"id":1,"op":"answer","dialog":9,"index":0}\n');
   await vi.waitFor(() => expect(readFileSync(events, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ kind: "result", id: 1, ok: false, error: "no open dialog 9" })), { timeout: 3000 });
   appendFileSync(commands, '{"id":2,"op":"answer","dialog":1,"index":0}\n');
   await vi.waitFor(() => expect(readFileSync(events, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))).toContainEqual(expect.objectContaining({ kind: "result", id: 2, ok: true, value: null })), { timeout: 3000 });
   await expect(answer).resolves.toBe(0);
  } finally {
   unwatchFile(commands);
   rmSync(dir, { recursive: true, force: true });
  }
 });
 it("returns commands after the id in file order, ignoring blanks", () => {
  const text = '\n{"id":4,"op":"url"}\n{"id":2,"op":"text"}\n\n{"id":5,"op":"quit"}\n';
  expect(readCommands(text, 2)).toEqual([{ id: 4, op: "url" }, { id: 5, op: "quit" }]);
  expect(highestId(text)).toBe(5);
  expect(highestId("\n")).toBe(0);
 });
 it("accepts every command and its fields", () => {
  const commands = [{ id: 1, op: "connect", link: "link" }, { id: 2, op: "disconnect" }, { id: 3, op: "answer", dialog: 7, index: 1 }, { id: 4, op: "click-notification", index: 0 }, { id: 5, op: "url" }, { id: 6, op: "text" }, { id: 7, op: "quit" }];
  expect(readCommands(commands.map((command) => JSON.stringify(command)).join("\n"), 0)).toEqual(commands);
 });
 it("accepts zero-argument window and settings ops", () => {
  const commands = [{ id: 8, op: "window-state" }, { id: 9, op: "close-window" }, { id: 10, op: "resize-window" }, { id: 11, op: "open-settings" }];
  expect(readCommands(commands.map((command) => JSON.stringify(command)).join("\n"), 0)).toEqual(commands);
 });
 it.each(['not json', '{"id":1,"op":"connect"}', '{"id":1,"op":"answer","index":0}', '{"id":1,"op":"answer","dialog":7}', '{"id":1,"op":"click-notification"}', '{"id":1,"op":"unknown"}', '{"op":"quit"}'])("rejects malformed command %s with its line number", (line) => {
  expect(() => readCommands(`\n${line}\n`, 0)).toThrow(`smoke control: line 2 is not a command: ${line}`);
 });
});
