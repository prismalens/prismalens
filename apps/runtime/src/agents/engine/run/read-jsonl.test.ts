// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readJsonl } from "./__fixtures__/read-jsonl.js";

const dir = mkdtempSync(join(tmpdir(), "pl-jsonl-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const log = (text: string) => {
	const path = join(dir, "log.jsonl");
	writeFileSync(path, text);
	return path;
};

describe("readJsonl", () => {
	it("leaves out a last line that is still being written", () => {
		expect(readJsonl(log('{"at":"serve"}\n{"at":"con'))).toEqual([{ at: "serve" }]);
	});

	it("reads a file with nothing written to it yet as no lines", () => {
		expect(readJsonl(log(""))).toEqual([]);
	});

	it("throws on a whole line that is not JSON", () => {
		expect(() => readJsonl(log('{"at":\n{"at":"serve"}\n'))).toThrow(SyntaxError);
	});
});
