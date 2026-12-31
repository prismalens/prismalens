// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { HarnessChild } from "../launch/types.js";
import { denyAllPolicy } from "../run/permission.js";
import { AcpSession, type AcpStreamItem } from "./acp-client.js";

type Wire = Record<string, unknown> & { method?: string };

/** An in-process agent: `init` is its `initialize` result, sent as is. */
function agent(
	init: Record<string, unknown>,
	{ promptResult, promptError, ...config }: {
		promptResult?: Record<string, unknown>;
		promptError?: Record<string, unknown>;
		sessionFailure?: boolean;
	} = {},
) {
	const sent: Wire[] = [];
	const stdout = new PassThrough();
	const say = (msg: Record<string, unknown>) =>
		stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
	const child = new EventEmitter() as EventEmitter & HarnessChild;
	child.stdin = new Writable({
		write(chunk, _enc, cb) {
			for (const line of String(chunk).split("\n").filter(Boolean)) {
				const msg = JSON.parse(line) as Wire;
				sent.push(msg);
				if (msg.method === "initialize") say({ id: msg.id, result: init });
				else if (msg.method === "session/new")
					say({ id: msg.id, result: { sessionId: "s1" } });
				else if (msg.method === "session/prompt" && promptResult) {
					say({ method: "session/update", params: { sessionId: "s1", update: partial } });
					say({ id: msg.id, result: promptResult });
				} else if (msg.method === "session/prompt" && promptError) {
					say({ id: msg.id, error: promptError });
				} else if (msg.method) say({ id: msg.id, result: {} });
			}
			cb();
		},
	});
	child.stdout = stdout;
	child.stderr = Readable.from([]);
	child.killed = false;
	child.kill = (signal = "SIGTERM") => {
		child.killed = true;
		process.nextTick(() => child.emit("close", null, signal));
		return true;
	};
	const session = new AcpSession({
		...config,
		command: "harness",
		args: [],
		cwd: tmpdir(),
		launcher: { spawn: () => child, destroy: async () => {} },
		permission: denyAllPolicy,
		authenticate: { methodId: "login", unlisted: true },
		initTimeoutMs: 1_000,
	});
	return { session, sent, say };
}

const methodsIn = (sent: Wire[]) =>
	sent.flatMap((m) => (m.method ? [m.method] : []));
const tick = () => new Promise<void>((r) => setImmediate(r));

const partial = {
	sessionUpdate: "agent_message_chunk",
	content: { type: "text", text: "Partial answer" },
};

describe("AcpSession: JetBrains Air sessionFailure", () => {
	const title = "Your credit balance is too low to access the API.";

	async function prompt(severity: string, stopReason: string, config: { sessionFailure?: boolean }) {
		const air = { version: 1, sessionFailure: { severity, title } };
		const { session, sent } = agent({ protocolVersion: 1 }, {
			...config,
			promptResult: { stopReason, _meta: { jetbrains: { air } } },
		});
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		return { items, init: sent.find((m) => m.method === "initialize") };
	}

	it("ignores an unsolicited credit error without opt-in", async () => {
		const { items } = await prompt("error", "end_turn", {});
		expect(items).toMatchObject([
			{ kind: "update", update: partial },
			{ kind: "done", stopReason: "end_turn" },
		]);
	});

	it.each([
		["error", "end_turn", { kind: "error", message: title, failure: { mode: "out_of_credit" } }],
		["warning", "end_turn", { kind: "done", stopReason: "end_turn" }],
		["error", "cancelled", { kind: "done", stopReason: "cancelled" }],
	] as const)("negotiates sessionFailure and preserves partial text for %s with %s, yielding %j", async (severity, stopReason, terminal) => {
		const { items, init } = await prompt(severity, stopReason, { sessionFailure: true });
		expect.soft(init).toHaveProperty(
			"params.clientCapabilities._meta.jetbrains.air",
			{ version: 1, capabilities: ["sessionFailure"] },
		);
		expect(items).toMatchObject([{ kind: "update", update: partial }, terminal]);
	});
});

/** codex-acp `AccountQuota.ts` and `CodexEventHandler.finishPromptTurn`: a quota stop rejects the prompt. */
describe("AcpSession: ACP's -32003, quota exceeded", () => {
	const air = (title: string) => ({
		_meta: {
			jetbrains: {
				air: {
					version: 1,
					sessionFailure: { id: "t1:error", revision: 1, category: "limit", severity: "error", title, actions: [] },
				},
			},
		},
	});
	const pool = { poolId: "codex", meterId: "primary", resetsAt: "2026-12-26T18:30:00.000Z" };

	it.each([
		["a plan limit in the CLI's words", "You've hit your usage limit. Try again at 3:45 PM.", { ...pool, ...air("You've hit your usage limit. Try again at 3:45 PM.") }, { mode: "usage_limit", retryAt: pool.resetsAt }],
		["a plan limit in words no rule names", "Allowance exhausted", { ...pool, ...air("Allowance exhausted") }, { mode: "usage_limit", retryAt: pool.resetsAt }],
		["a limit that refuses the turn before it starts", "Allowance exhausted", pool, { mode: "usage_limit", retryAt: pool.resetsAt }],
		["a limit whose reset is no time", "Allowance exhausted", { ...pool, resetsAt: "soon" }, { mode: "usage_limit" }],
		["a project's spend limit", "Your project has reached its spend limit.", air("Your project has reached its spend limit."), { mode: "spend_cap" }],
		["an empty balance", "Your credit balance is too low to access the API.", undefined, { mode: "out_of_credit" }],
		["no data and no known words", "Quota exceeded", undefined, { mode: "usage_limit" }],
	] as const)("ends the turn as a provider stop, never a refused message: %s", async (_case, message, data, stop) => {
		const { session } = agent(
			{ protocolVersion: 1 },
			{ sessionFailure: true, promptError: { code: -32003, message, ...(data ? { data } : {}) } },
		);
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(items).toEqual([{ kind: "error", message, failure: { ...stop, code: "quota_exceeded" } }]);
	});

	it("control: another agent error in the same words is still a refused message", async () => {
		const { session } = agent({ protocolVersion: 1 }, { promptError: { code: -32603, message: "Allowance exhausted" } });
		await session.open();
		const items: AcpStreamItem[] = [];
		for await (const item of session.prompt("go")) items.push(item);
		await session.close();
		expect(items).toEqual([{ kind: "error", message: "Allowance exhausted", refused: true }]);
	});
});

describe("AcpSession: the ACP protocol version is verified at initialize", () => {
	it("control: version 1 goes on to authenticate and session/new", async () => {
		const { session, sent } = agent({ protocolVersion: 1 });
		await session.open();
		expect(methodsIn(sent)).toEqual([
			"initialize",
			"authenticate",
			"session/new",
		]);
		expect(sent[0]).not.toHaveProperty("params.clientCapabilities._meta.jetbrains");
		await session.close();
	});

	it.each([
		["missing", {}, "Missing or malformed ACP protocol version; expected 1"],
		["null", { protocolVersion: null }, "Missing or malformed ACP protocol version; expected 1"],
		["a string", { protocolVersion: "1" }, "Missing or malformed ACP protocol version; expected 1"],
		["a non-numeric string", { protocolVersion: "latest" }, "Missing or malformed ACP protocol version; expected 1"],
		["an object", { protocolVersion: { major: 1 } }, "Missing or malformed ACP protocol version; expected 1"],
		["a fraction", { protocolVersion: 1.5 }, "Missing or malformed ACP protocol version; expected 1"],
		["0", { protocolVersion: 0 }, "Unsupported ACP protocol version 0; expected 1"],
		["2", { protocolVersion: 2 }, "Unsupported ACP protocol version 2; expected 1"],
		["999", { protocolVersion: 999 }, "Unsupported ACP protocol version 999; expected 1"],
	])(
		"a version that is %s is refused by name, and nothing follows initialize",
		async (_name, version, message) => {
			const { session, sent } = agent(version);
			const outcome = await session.open().then(
				() => "opened",
				(err: Error) => err.message,
			);
			await session.close();
			expect(methodsIn(sent)).toEqual(["initialize"]);
			expect(outcome).toBe(message);
		},
	);
});

describe("AcpSession: what the agent sends that the client does not handle", () => {
	it.each([
		["vendor/ask", 41],
		["_vendor/ask", "agent-ask"],
		["terminal/create", 0],
		["session/unknown", 7],
	])("%s (id %j) is answered -32601 under the same id", async (method, id) => {
		const { session, sent, say } = agent({ protocolVersion: 1 });
		await session.open();
		const before = sent.length;
		say({ id, method, params: { sessionId: "s1" } });
		await tick();
		expect(sent.slice(before)).toEqual([
			{
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: expect.any(String) },
			},
		]);
		await session.close();
	});

	it("an unknown notification, plain or extension, is not answered", async () => {
		const { session, sent, say } = agent({ protocolVersion: 1 });
		await session.open();
		const before = sent.length;
		say({ method: "vendor/notice", params: {} });
		say({ method: "_vendor/notice", params: {} });
		await tick();
		expect(sent.slice(before)).toEqual([]);
		await session.close();
	});
});
