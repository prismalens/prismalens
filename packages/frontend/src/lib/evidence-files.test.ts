// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import type { RunStep } from "@/components/run/run-steps";
import {
	locate,
	sizeWord,
	stepFile,
} from "./evidence-files";

const sha = "a1b2c3d4e5f678901234567890abcdef12345678";

const ws: RunWorkspace = {
	layout: "single",
	cwd: "/ws/repo",
	repos: [
		{
			name: "checkout-api",
			dir: "/ws/repo",
			sourceKind: "url",
			url: "https://github.com/acme/checkout-api.git",
			subPath: null,
			connectionId: null,
			head: sha,
			branch: "main",
		},
	],
};

describe("locate", () => {
	it("parses line and end line from colon and hash ranges", () => {
		expect(locate("src/db/pool.ts:41-42", ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: 41,
			end: 42,
		});
		expect(locate("src/db/pool.ts#L41-L42", ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: 41,
			end: 42,
		});
	});

	it("handles a single line and clamped inverted ranges", () => {
		expect(locate("src/db/pool.ts:41", ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: 41,
			end: 41,
		});
		expect(locate("src/db/pool.ts:42-41", ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: 42,
			end: 42,
		});
	});

	it("locates an absolute path under the repo dir", () => {
		expect(locate("/ws/repo/src/db/pool.ts", ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: null,
			end: null,
		});
	});

	it("rejects path traversal with null", () => {
		expect(locate("src/../../etc/passwd", ws)).toBeNull();
	});

	it("returns null when no workspace is provided", () => {
		expect(locate("src/db/pool.ts:41-42", null)).toBeNull();
		expect(locate("src/db/pool.ts:41-42", undefined)).toBeNull();
	});
});

describe("stepFile", () => {
	const stepBase = {
		callId: "call-1",
		title: "read file",
		command: "read src/db/pool.ts",
		ok: true,
		unfinished: false,
		output: "content",
		at: "2026-10-21T00:00:00Z",
		took: 1,
		input: null,
	};

	it("returns a FileAt only for file kind with verb Read and a path", () => {
		const validStep: RunStep = {
			...stepBase,
			n: 1,
			kind: "file",
			verb: "Read",
			path: "src/db/pool.ts",
			line: 10,
		};
		expect(stepFile(validStep, ws)).toEqual({
			repo: "checkout-api",
			path: "src/db/pool.ts",
			line: 10,
			end: 10,
		});

		const commandStep: RunStep = {
			...stepBase,
			n: 2,
			kind: "command",
			verb: "Read",
			path: "src/db/pool.ts",
		};
		expect(stepFile(commandStep, ws)).toBeNull();

		const writeStep: RunStep = {
			...stepBase,
			n: 3,
			kind: "file",
			verb: "Wrote",
			path: "src/db/pool.ts",
		};
		expect(stepFile(writeStep, ws)).toBeNull();

		const noPathStep: RunStep = {
			...stepBase,
			n: 4,
			kind: "file",
			verb: "Read",
			path: null,
		};
		expect(stepFile(noPathStep, ws)).toBeNull();
	});

});

describe("sizeWord", () => {
	it("formats byte sizes into KB and MB strings", () => {
		expect(sizeWord(812 * 1024)).toBe("812 KB");
		expect(sizeWord(2.3 * 1024 * 1024)).toBe("2.3 MB");
		expect(sizeWord(1024 * 1024)).toBe("1 MB");
	});
});
