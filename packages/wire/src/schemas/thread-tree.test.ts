// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	AgentProposalChangeSchema,
	ProposalChangeSchema,
	ThreadLinksSchema,
} from "./thread-tree.js";

describe("a proposal to change an agent-started thread setting", () => {
	const stored = { kind: "setting", key: "children", value: 3 };

	it("still reads as stored, and no agent can propose one", () => {
		expect(ProposalChangeSchema.parse(stored)).toEqual(stored);
		expect(AgentProposalChangeSchema.safeParse(stored).success).toBe(false);
	});
});

describe("a thread's links", () => {
	const subagent = (i: number, state: "completed" | "running" = "completed") => ({
		sessionId: `s${i}`,
		parentSessionId: null,
		title: `sub ${i}`,
		state,
		startedAt: "2026-11-18T00:00:00.000Z",
		endedAt: null,
	});
	const links = (count: number, total: number) => ({
		startedBy: null,
		started: [],
		subagents: Array.from({ length: count }, (_, i) => subagent(i)),
		subagentsTotal: total,
		chainId: "root",
	});

	it("takes more than 200 sub-agents, still running ones past the newest 200, and keeps their total", () => {
		const subagents = [...links(200, 230).subagents, subagent(200, "running")];
		const parsed = ThreadLinksSchema.safeParse({ ...links(0, 230), subagents });
		expect(parsed.success).toBe(true);
		expect(parsed.data?.subagents).toEqual(subagents);
		expect((parsed.data as { subagentsTotal?: number } | undefined)?.subagentsTotal).toBe(230);
	});
});
