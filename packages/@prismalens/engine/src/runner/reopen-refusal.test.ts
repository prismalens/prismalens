// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { AcpRpcError } from "./acp-client.js";
import {
	AcpTimeoutError,
	classifyReopenFailure,
	ReopenRefused,
} from "./reopen-refusal.js";

const rpc = (code: number, message: string, data?: unknown) =>
	new AcpRpcError(
		message,
		code,
		data === undefined ? undefined : JSON.stringify(data),
		data,
	);

describe("classifyReopenFailure (#1334 L3-04)", () => {
	it.each([
		["Claude's missing session", rpc(-32002, "Resource not found", { sessionId: "s" }), "missing"],
		["Codex's missing session", rpc(-32002, "Session not found: s"), "missing"],
		["Codex's archived session", rpc(-32600, "Invalid request", { reason: "archived" }), "missing"],
		["OpenCode's missing session", rpc(-32602, "session not found: s"), "missing"],
		["OpenCode's session from another folder", rpc(-32602, "session s does not belong to cwd /x"), "missing"],
		["ACP's auth required", rpc(-32000, "Authentication required"), "auth"],
		["a rejected key", rpc(-32603, "invalid x-api-key"), "auth"],
		["an open that timed out", new AcpTimeoutError("ACP session/load timed out after 120000ms"), "timeout"],
		["a busy provider", rpc(-32603, "API Error: 529 overloaded"), "provider"],
		["an unrelated invalid param", rpc(-32602, "cwd must be absolute"), "unclassified"],
		["an internal error", rpc(-32603, "boom"), "unclassified"],
		["the agent's pipe closing", new Error("harness exited early (code=1 signal=null)"), "exit"],
	])("%s is %s", (_name, err, kind) => {
		expect(classifyReopenFailure(err).kind).toBe(kind);
	});

	it("keeps the agent's own words, at most 200 characters, and the provider failure it names", () => {
		expect(classifyReopenFailure(rpc(-32002, "Resource not found")).said).toBe(
			"Resource not found",
		);
		expect(classifyReopenFailure(rpc(-32603, "x".repeat(300))).said).toBe(
			"x".repeat(200),
		);
		expect(
			classifyReopenFailure(rpc(-32603, "API Error: 529 overloaded")).failure
				?.mode,
		).toBe("overloaded");
		expect(classifyReopenFailure(rpc(-32002, "Resource not found")).failure).toBeUndefined();
	});

	it("a refusal carries its kind and the agent's words as its message", () => {
		const refused = new ReopenRefused(
			classifyReopenFailure(rpc(-32000, "Authentication required")),
		);
		expect(refused.message).toBe("Authentication required");
		expect(refused.refusal).toEqual({ kind: "auth", said: "Authentication required" });
	});
});
