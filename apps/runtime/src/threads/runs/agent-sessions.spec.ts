// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { agentSessionsOf, followUpRoute } from "./follow-up-route.js";

const session = { acpSessionId: "session-1", seenSeq: 4, receipts: 1, checkpoint: null, model: null, effort: null };

describe("agentSessionsOf instance keys", () => {
	it("decodes a legacy harness key as the external login", () => {
		expect(agentSessionsOf(JSON.stringify({ "claude-code": session }))).toEqual({
			"claude-code": { ...session, harness: "claude-code" },
		});
	});

	it("decodes an instance key with its harness", () => {
		expect(agentSessionsOf(JSON.stringify({ cltestinstance12345678901: { ...session, harness: "claude-code" } }))).toEqual({
			cltestinstance12345678901: { ...session, harness: "claude-code" },
		});
	});

	it("drops a harness key that names another harness", () => {
		expect(agentSessionsOf(JSON.stringify({ codex: { ...session, harness: "claude-code" } }))).toEqual({});
	});
});

it("hands off when choosing another instance of the same harness", () => {
	const instanceA = "clinstanceaaaaaaaaaaaaaaa";
	const instanceB = "clinstancebbbbbbbbbbbbbbb";
	const inv = {
		harness: "claude-code",
		agentInstance: instanceA,
		acpSessionId: "session-a",
		agentSessions: JSON.stringify({ [instanceB]: { ...session, harness: "claude-code" } }),
	};
	expect(followUpRoute(inv, "claude-code", { agentInstance: instanceB })).toEqual({
		route: "handoff", harness: "claude-code", agentInstance: instanceB,
	});
});

