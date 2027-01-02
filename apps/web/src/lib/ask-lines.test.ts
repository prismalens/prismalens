// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import {
	askSubject,
	askHeading,
	revealed,
	waitedFor,
} from "./ask-lines.js";

const makeAsk = (over: Partial<PendingAsk> = {}): PendingAsk => ({
	askId: "11111111-1111-4111-8111-111111111111",
	threadId: "22222222-2222-4222-8222-222222222222",
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Ask Title",
	openedAt: "2026-11-12T12:00:00.000Z",
	...over,
});

describe("ask-lines (#1101 category 8)", () => {
	it("askSubject", () => {
		// Command in permission
		const askCmd = makeAsk({
			permission: {
				command: "git status",
				options: [],
				toolKind: null,
			},
		});
		expect(askSubject(askCmd)).toBe("git status");

		// Detail fallback
		const askDetail = makeAsk({
			detail: "Delete the database",
		});
		expect(askSubject(askDetail)).toBe("Delete the database");

		// Input fallback
		const askInput = makeAsk({
			permission: {
				input: "{\"flag\": true}",
				options: [],
				toolKind: null,
			},
		});
		expect(askSubject(askInput)).toBe("{\"flag\": true}");

		// Null fallback
		const askEmpty = makeAsk();
		expect(askSubject(askEmpty)).toBe(null);
	});

	it("askSubject gives an MCP tool's whole input, not only the path or command in it", () => {
		const input = '{"path": "a.txt", "content": "hello"}';
		const permission = { command: "a.txt", input, options: [], toolKind: null };
		expect(askSubject(makeAsk({ detail: "a.txt", permission }))).toBe(input);
		// A PrismaLens tool's card words its request; its raw input is not that.
		expect(
			askSubject(
				makeAsk({
					detail: "Check the pool",
					source: { kind: "tool", tool: "pl_thread_start", requestId: "r1" },
					permission: { input, options: [], toolKind: "act" },
				}),
			),
		).toBe("Check the pool");
	});

	it.each([
		["the same file, named from its folder", "src/a.ts", "/w/src/a.ts"],
		["another file", "/w/b.ts", "/w/b.ts\n/w/src/a.ts"],
		["a file whose name only ends alike", "c/a.ts", "c/a.ts\n/w/src/a.ts"],
		["a command", "npm test", "npm test\n/w/src/a.ts"],
	])("askSubject lists the files beside what the call names: %s", (_case, command, shown) => {
		const permission = { command, paths: ["/w/src/a.ts"], options: [], toolKind: "edit" };
		expect(askSubject(makeAsk({ permission }))).toBe(shown);
	});

	it("askHeading is the agent's reason, else a title that says more than the command", () => {
		const run = (title: string, says?: string) =>
			makeAsk({
				title,
				permission: {
					command: "git status",
					options: [],
					toolKind: "execute",
					...(says ? { says } : {}),
				},
			});
		expect(askHeading(run("Bash", "Check the tree"))).toBe("Check the tree");
		expect(askHeading(run("`git status`"))).toBe(null);
		expect(askHeading(run("Bash"))).toBe(null);
		expect(askHeading(run("Read the working tree"))).toBe(
			"Read the working tree",
		);
	});

	it("askHeading keeps a one-word operation beside a path", () => {
		const ask = makeAsk({
			title: "Delete",
			permission: { command: "/tmp/a", options: [], toolKind: "delete" },
		});
		expect(askHeading(ask)).toBe("Delete");
	});

	// b03f1e07d: an ask's wait reads in the kit's one relative format.
	it("waitedFor", () => {
		const now = Date.parse("2026-11-12T12:00:00.000Z");

		// Just now (< 1 min)
		expect(waitedFor(new Date(now - 30_000).toISOString(), now)).toBe("now");

		// 3 min (< 60 min)
		expect(waitedFor(new Date(now - 3 * 60_000).toISOString(), now)).toBe("3m");

		// 2 h (< 24 h)
		expect(waitedFor(new Date(now - 2 * 3600_000).toISOString(), now)).toBe("2h");

		// 3 d (>= 24 h)
		expect(waitedFor(new Date(now - 3 * 86400_000).toISOString(), now)).toBe("3d");
	});
});

describe("what an approval reads", () => {
	it("names every file an edit touches, and only the command of a command", () => {
		const permission = { options: [], command: "a.ts", paths: ["a.ts", "b.ts"] };
		expect(askSubject(makeAsk({ permission: { ...permission, toolKind: "edit" } }))).toBe("a.ts\nb.ts");
		expect(askSubject(makeAsk({ permission: { ...permission, toolKind: "execute", command: "mv a.ts b.ts" } }))).toBe(
			"mv a.ts b.ts",
		);
	});

	it("spells out characters that hide or reorder text, and leaves the rest alone", () => {
		expect(revealed("rm \u202Egpj.exe\u202C\u200B -rf")).toBe("rm [U+202E]gpj.exe[U+202C][U+200B] -rf");
		const plain = "echo \"caf\u00e9 \u0634\u0643\u0631\u0627 \u{1F468}\u200D\u{1F469}\"\n\tls";
		expect(revealed(plain)).toBe(plain);
	});
});
