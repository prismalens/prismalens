// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A drive that stops answering: its reads never settle, so the look-up has to end by itself. */
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string | "hangs">();
vi.mock("node:fs/promises", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs/promises")>()),
	readFile: (path: string) => {
		const text = files.get(path);
		if (text === "hangs") return new Promise(() => {});
		return text === undefined
			? Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }))
			: Promise.resolve(text);
	},
}));

const { BRANCH_READ_MS, branchAt } = await import("./git.js");

const dir = join("drive", "repo");
const at = (...parts: string[]) => join(dir, ".git", ...parts);

beforeEach(() => {
	files.clear();
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("branchAt on a drive that stops answering", () => {
	it.each([
		["the .git entry", { [join(dir, ".git")]: "hangs" }],
		["HEAD", { [at("HEAD")]: "hangs" }],
		[
			"the stopped rebase's branch name",
			{ [at("HEAD")]: "0123abcd\n", [at("rebase-merge", "head-name")]: "hangs" },
		],
	])("answers undefined at the deadline when %s does not answer", async (_what, held) => {
		for (const [path, text] of Object.entries(held)) files.set(path, text);
		const answer = vi.fn();
		void branchAt(dir).then(answer);

		await vi.advanceTimersByTimeAsync(BRANCH_READ_MS - 1);
		expect(answer).toHaveBeenCalledTimes(0);
		await vi.advanceTimersByTimeAsync(1);
		expect(answer.mock.calls).toEqual([[undefined]]);
	});

	it("answers the branch and leaves no timer behind when the drive answers", async () => {
		files.set(at("HEAD"), "ref: refs/heads/pl/walk5-notes\n");
		expect(await branchAt(dir)).toBe("pl/walk5-notes");
		expect(vi.getTimerCount()).toBe(0);
	});
});
