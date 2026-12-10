// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { AcpRpcError } from "./acp-client.js";
import {
	AcpTimeoutError,
	classifyReopenFailure,
	ReopenRefused,
} from "./reopen-refusal.js";

describe("classifyReopenFailure (#1334 L3-04)", () => {
	it.each([
		{
			name: "Claude -32002 Resource not found",
			err: new AcpRpcError("Resource not found", -32002),
			expected: { kind: "missing", said: "Resource not found" },
		},
		{
			name: "Codex -32002 Session not found",
			err: new AcpRpcError("Session not found: s", -32002),
			expected: { kind: "missing", said: "Session not found: s" },
		},
		{
			name: "Codex archived -32600",
			err: new AcpRpcError(
				"Invalid request",
				-32600,
				JSON.stringify({ reason: "archived" }),
				{ reason: "archived" },
			),
			expected: { kind: "missing", said: "Invalid request" },
		},
		{
			name: "OpenCode -32602 session not found",
			err: new AcpRpcError("session not found: s", -32602),
			expected: { kind: "missing", said: "session not found: s" },
		},
		{
			name: "OpenCode -32602 wrong cwd",
			err: new AcpRpcError("session s does not belong to cwd /x", -32602),
			expected: { kind: "missing", said: "session s does not belong to cwd /x" },
		},
		{
			name: "auth -32000 Authentication required",
			err: new AcpRpcError("Authentication required", -32000),
			expected: { kind: "auth", said: "Authentication required" },
		},
		{
			name: "auth -32603 invalid x-api-key",
			err: new AcpRpcError("invalid x-api-key", -32603),
			expected: { kind: "auth", said: "invalid x-api-key" },
		},
		{
			name: "AcpTimeoutError",
			err: new AcpTimeoutError("ACP session/load timed out after 120000ms"),
			expected: {
				kind: "timeout",
				said: "ACP session/load timed out after 120000ms",
			},
		},
		{
			name: "provider -32603 overloaded",
			err: new AcpRpcError("API Error: 529 overloaded", -32603),
			expected: {
				kind: "provider",
				said: "API Error: 529 overloaded",
				failure: { mode: "overloaded" },
			},
		},
		{
			name: "unclassified -32602 cwd must be absolute",
			err: new AcpRpcError("cwd must be absolute", -32602),
			expected: { kind: "unclassified", said: "cwd must be absolute" },
		},
		{
			name: "unclassified -32603 boom",
			err: new AcpRpcError("boom", -32603),
			expected: { kind: "unclassified", said: "boom" },
		},
		{
			name: "exit plain Error",
			err: new Error("harness exited early (code=1 signal=null)"),
			expected: {
				kind: "exit",
				said: "harness exited early (code=1 signal=null)",
			},
		},
	])("$name -> $expected.kind", ({ err, expected }) => {
		expect(classifyReopenFailure(err)).toMatchObject(expected);
	});

	it("slices said to 200 characters and ReopenRefused carries refusal and message", () => {
		const longMsg = "a".repeat(250);
		const refusal = classifyReopenFailure(new AcpRpcError(longMsg, -32603));
		expect(refusal).toEqual({ kind: "unclassified", said: "a".repeat(200) });

		const refused = new ReopenRefused(refusal);
		expect(refused.message).toBe("a".repeat(200));
		expect(refused.refusal).toEqual(refusal);
	});
});
