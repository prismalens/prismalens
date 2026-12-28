// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	alwaysLine,
	askSubject,
	askHeading,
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

	// 3d891b694: an agent's ask offers Always only when the agent offered allow_always;
	// PrismaLens's own tool asks still remember by identity.
	it("alwaysLine", () => {
		// No identity or plan variant -> null
		const noIdAsk = makeAsk();
		expect(alwaysLine(noIdAsk)).toBe(null);

		const planAsk = makeAsk({
			permission: {
				identity: "id-123",
				variant: "plan",
				options: [],
				toolKind: null,
			},
		});
		expect(alwaysLine(planAsk)).toBe(null);

		// An agent's ask with an identity but no allow_always on offer -> null
		const noOfferAsk = makeAsk({
			permission: { identity: "id-123", options: [], toolKind: null },
		});
		expect(alwaysLine(noOfferAsk)).toBe(null);

		// An agent's ask whose agent offered allow_always
		const offeredAsk = makeAsk({
			permission: {
				options: [
					{ optionId: "allow", name: "Allow", kind: "allow_once" },
					{ optionId: "always", name: "Always", kind: "allow_always" },
				],
				toolKind: null,
			},
		});
		expect(alwaysLine(offeredAsk)).toBe(
			"Always allow lets the agent decide which future requests your approval covers in this session.",
		);

		const tool = { kind: "tool" as const, tool: "pl_cron_create", requestId: "r1" };
		// A tool's ask with a pattern
		const patternAsk = makeAsk({
			source: tool,
			permission: {
				identity: "id-123",
				pattern: "git *",
				options: [],
				toolKind: null,
			},
		});
		expect(alwaysLine(patternAsk)).toBe("Always allows git * in this thread from now on.");

		// A tool's ask without a pattern (exact action)
		const exactAsk = makeAsk({
			source: tool,
			permission: {
				identity: "id-123",
				options: [],
				toolKind: null,
			},
		});
		expect(alwaysLine(exactAsk)).toBe("Always allows this exact action in this thread from now on.");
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
