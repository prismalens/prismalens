// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	alwaysCovers,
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

	it("alwaysCovers names what a standing yes to an agent's ask covers, and where", () => {
		const once = { optionId: "a", name: "Allow", kind: "allow_once" as const };
		const agentAsk = (permission: object) =>
			makeAsk({ permission: { options: [once], toolKind: null, ...permission } });
		const command = agentAsk({ allow: { kind: "command", rule: "pnpm test", label: "pnpm test" } });
		expect(alwaysCovers(command, true)).toBe("Every pnpm test command in this project");
		expect(alwaysCovers(command, false)).toBe("Every pnpm test command in this thread");
		const covers = (kind: string, label: string) =>
			alwaysCovers(agentAsk({ allow: { kind, rule: "r", label } }), true);
		expect(covers("exact", "git push")).toBe("This exact command in this project");
		expect(covers("file", "cart.ts")).toBe("Edits to cart.ts in this project");
		expect(covers("tool", "search_pages")).toBe("Every search_pages call in this project");
		expect(covers("site", "docs.example.com")).toBe("Every read from docs.example.com in this project");
	});

	it("alwaysCovers offers nothing for a plan, or a yes nobody can hold", () => {
		const once = { optionId: "a", name: "Allow", kind: "allow_once" as const };
		const allow = { kind: "exact" as const, rule: "h", label: "git commit" };
		expect(alwaysCovers(makeAsk(), true)).toBeNull();
		expect(
			alwaysCovers(makeAsk({ permission: { options: [once], toolKind: null, variant: "plan", allow } }), true),
		).toBeNull();
		expect(alwaysCovers(makeAsk({ permission: { options: [once], toolKind: null } }), true)).toBeNull();
	});

	it("alwaysCovers leaves an unnamed one to the agent that offers to hold it", () => {
		const always = { optionId: "b", name: "Always", kind: "allow_always" as const };
		expect(alwaysCovers(makeAsk({ permission: { options: [always], toolKind: null } }), true)).toBe(
			"What the agent finds alike",
		);
	});

	it("alwaysCovers names a PrismaLens tool's own rule", () => {
		const source = { kind: "tool" as const, tool: "pl_cron_create", requestId: "r1" };
		const permission = { identity: "id-123", options: [], toolKind: null };
		expect(alwaysCovers(makeAsk({ source, permission: { ...permission, pattern: "git *" } }), true)).toBe(
			"git * in this thread",
		);
		expect(alwaysCovers(makeAsk({ source, permission }), true)).toBe("This exact action in this thread");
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
