// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { eventLine, readCommands, highestId } from "./smoke-control.js";

describe("smoke control", () => {
 it("encodes event metadata and a newline", () => expect(eventLine({ type: "connected", url: "http://localhost:6611" }, "now", 42)).toBe('{"at":"now","pid":42,"type":"connected","url":"http://localhost:6611"}\n'));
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
 it.each(['not json', '{"id":1,"op":"connect"}', '{"id":1,"op":"answer","index":0}', '{"id":1,"op":"answer","dialog":7}', '{"id":1,"op":"click-notification"}', '{"id":1,"op":"unknown"}', '{"op":"quit"}'])("rejects malformed command %s with its line number", (line) => {
  expect(() => readCommands(`\n${line}\n`, 0)).toThrow(`smoke control: line 2 is not a command: ${line}`);
 });
});
