// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	alwaysAnswer,
	alwaysOffer,
	askHeading,
	askLang,
	askLine,
	askSubject,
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

	it.each([
		["pnpm test\n  --run shop", "pnpm test --run shop"],
		["set -e\nexport A=1", "set -e export A=1"],
	])("askLine puts a command on one line: %j", (command, line) => {
		expect(
			askLine(makeAsk({ permission: { command, options: [], toolKind: null } })),
		).toBe(line);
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
		["the agent's reason", { says: "Seed the shop", command: "make seed" }, "make seed", "Seed the shop"],
		["a title that says more than the command", { command: "make seed" }, "Seed the shop", "Seed the shop"],
		["nothing where the title is the command", { command: "make seed" }, "`make seed`", null],
		["nothing where the title is the tool's name", { command: "make seed" }, "Bash", null],
		["the title of a call with no command", { input: "{}" }, "Merge PR #7", "Merge PR #7"],
	])("askHeading is %s", (_name, permission, title, heading) => {
		expect(askHeading(makeAsk({ title, permission: { options: [], toolKind: null, ...permission } }))).toEqual(heading);
	});

	it.each([
		["a shell command", { command: "git status" }, "bash"],
		["a PowerShell command", { command: "Get-ChildItem $env:TEMP" }, "ps1"],
		["an object sent as input", { input: '{"flag": true}' }, "json"],
		["a list sent as input", { input: "[1, 2]" }, "json"],
		["a path", { input: "src/pool.ts" }, null],
		["nothing to approve", {}, null],
	])("askLang of %s", (_name, permission, lang) => {
		expect(
			askLang(makeAsk({ permission: { options: [], toolKind: null, ...permission } })),
		).toBe(lang);
	});

	const once = { optionId: "a", name: "Allow", kind: "allow_once" as const };
	const agentAsk = (permission: object) =>
		makeAsk({ permission: { options: [once], toolKind: null, ...permission } });

	it.each([
		["a project", true, "project"],
		["no project", false, "thread"],
	] as const)(
		"alwaysOffer in %s names what PrismaLens would hold, and its own place",
		(_case, inProject, place) => {
			const covers = (kind: string, label: string) =>
				alwaysOffer(agentAsk({ allow: { kind, rule: "r", label } }), inProject);
			const where = `in this ${place}`;
			expect(covers("command", "pnpm test")).toEqual({
				covers: `Every pnpm test command ${where}`,
				place,
			});
			expect(covers("exact", "git push")).toEqual({
				covers: `This exact command ${where}`,
				place,
			});
			expect(covers("file", "cart.ts")).toEqual({
				covers: `Edits to cart.ts ${where}`,
				place,
			});
			expect(covers("tool", "search_pages")).toEqual({
				covers: `Every search_pages call ${where}`,
				place,
			});
			expect(covers("site", "docs.example.com")).toEqual({
				covers: `Every read from docs.example.com ${where}`,
				place,
			});
		},
	);

	it("alwaysOffer offers nothing for a plan, or a yes nobody can hold", () => {
		const allow = { kind: "exact" as const, rule: "h", label: "git commit" };
		expect(alwaysOffer(makeAsk(), true)).toBeNull();
		expect(alwaysOffer(agentAsk({ variant: "plan", allow }), true)).toBeNull();
		expect(alwaysOffer(agentAsk({}), true)).toBeNull();
	});

	it("alwaysOffer leaves a yes PrismaLens cannot hold to the agent, with no place to choose", () => {
		const always = { optionId: "b", name: "Always", kind: "allow_always" as const };
		const allow = { kind: "exact" as const, rule: "h", label: "git commit" };
		for (const permission of [{}, { allow }])
			expect(
				alwaysOffer(
					makeAsk({ permission: { options: [always], toolKind: null, ...permission } }),
					true,
				),
			).toEqual({ covers: "What the agent finds alike" });
	});

	it("alwaysOffer names a PrismaLens tool's own rule, with no place to choose", () => {
		const source = { kind: "tool" as const, tool: "pl_cron_create", requestId: "r1" };
		const permission = { identity: "id-123", options: [], toolKind: null };
		expect(alwaysOffer(makeAsk({ source, permission: { ...permission, pattern: "git *" } }), true)).toEqual({
			covers: "git * in this thread",
		});
		expect(alwaysOffer(makeAsk({ source, permission }), true)).toEqual({
			covers: "This exact action in this thread",
		});
	});

	it.each([
		[false, { kind: "permission", decision: "approve", scope: "always" }],
		[true, { kind: "permission", decision: "approve", scope: "always", everywhere: true }],
	])("alwaysAnswer(%s) carries everywhere only when true", (everywhere, answer) => {
		expect(alwaysAnswer(everywhere)).toStrictEqual(answer);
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
