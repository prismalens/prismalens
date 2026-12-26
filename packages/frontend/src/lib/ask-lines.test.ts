// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	alwaysCovers,
	askLine,
	askSubject,
	exactInput,
	waitedFor,
	whyAsked,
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
		["@'\nwhile IFS= read -r line; do\n  echo \"$line\"\ndone\n'@", 'echo "$line"'],
		["#!/bin/bash\nset -e\nROOT=/srv\n\nrm -rf \"$ROOT/build\"", 'rm -rf "$ROOT/build"'],
		["import json\njson.dump({}, out)", "json.dump({}, out)"],
		["set -e\nexport A=1", "set -e export A=1"],
	])("askLine names the first line of a script that does something: %j", (command, line) => {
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

	it("exactInput gives an MCP tool's whole input, not only the command in it", () => {
		const input = '{"command": "ls", "cwd": "/srv"}';
		expect(exactInput(makeAsk({ permission: { command: "ls", input, options: [], toolKind: null } }))).toBe(input);
		expect(exactInput(makeAsk({ permission: { command: "ls", options: [], toolKind: null } }))).toBe("ls");
	});

	it("whyAsked", () => {
		// Tool ask
		const toolAsk = makeAsk({ source: { kind: "tool", tool: "test-tool", requestId: "r1" } });
		expect(whyAsked(toolAsk, "full-access")).toBe("PrismaLens tools always ask the host first.");
		expect(whyAsked(toolAsk, "supervised")).toBe(null);
		expect(whyAsked(toolAsk, null)).toBe(null);

		// A tool that follows the thread's level
		const levelAsk = (why: "level" | "not_an_edit" | "auto_passed_on") =>
			makeAsk({
				source: { kind: "tool", tool: "pl_pr_finish", requestId: "r1" },
				permission: { why, options: [], toolKind: "act" },
			});
		expect(whyAsked(levelAsk("level"), "supervised")).toBe(null);
		// No stored level asks as Ask always does.
		expect(whyAsked(levelAsk("level"), null)).toBe(null);
		expect(whyAsked(levelAsk("not_an_edit"), "auto-edits")).toBe("Asked because Auto-accept edits runs only file edits by itself.");
		expect(whyAsked(levelAsk("auto_passed_on"), "auto")).toBe("Asked because Auto's review left this action to you.");

		// Question ask
		const questionAsk = makeAsk({ kind: "question" });
		expect(whyAsked(questionAsk, null)).toBe(null);

		// Plan variant permission
		const planAsk = makeAsk({
			kind: "permission",
			permission: {
				variant: "plan",
				options: [],
				toolKind: null,
			},
		});
		expect(whyAsked(planAsk, null)).toBe("The agent finished planning and waits for your go.");

		// A thread that asks every time needs no reason; another mode does.
		const askWithLevel = makeAsk();
		expect(whyAsked(askWithLevel, "supervised")).toBe(null);
		expect(whyAsked(askWithLevel, null)).toBe(null);
		expect(whyAsked(askWithLevel, "auto")).toBe("Asked because this thread runs in Auto.");
	});

	it("whyAsked says Auto's review left the action to the person, at Auto and when the level is unknown", () => {
		const passedOn = makeAsk({
			kind: "permission",
			permission: { toolKind: "execute", options: [], why: "auto_passed_on" },
		});
		expect(whyAsked(passedOn, "auto")).toBe("Asked because Auto's review left this action to you.");
		expect(whyAsked(passedOn, null)).toBe("Asked because Auto's review left this action to you.");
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

	it("alwaysCovers offers nothing for a plan, a one-time act, or a yes nobody can hold", () => {
		const once = { optionId: "a", name: "Allow", kind: "allow_once" as const };
		const allow = { kind: "exact" as const, rule: "h", label: "git commit" };
		expect(alwaysCovers(makeAsk(), true)).toBeNull();
		expect(
			alwaysCovers(makeAsk({ permission: { options: [once], toolKind: null, variant: "plan", allow } }), true),
		).toBeNull();
		expect(
			alwaysCovers(
				makeAsk({ permission: { options: [once], toolKind: null, allow, action: { kind: "commit" } } }),
				true,
			),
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
