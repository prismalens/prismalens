// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The lifted thread limits, through the routes and the agent's own tools (#1334 L10). */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../test/scenarios/support/scenario-app.js";
import { runDirFor } from "./dispatch/thread-run.js";
import { UsageService } from "../agents/usage/usage.service.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 15_000 }); // 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();
const DAY = 24 * 60 * 60_000;

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

beforeEach(async () => {
	const prisma = await pl.prisma();
	await prisma.thread.deleteMany();
	await prisma.setting.deleteMany({ where: { key: "threads.list" } });
});

const ago = (days: number) => new Date(Date.now() - days * DAY);

async function thread(over: Record<string, unknown> = {}) {
	const id = randomUUID();
	await (await pl.prisma()).thread.create({
		data: {
			id,
			status: "completed",
			harness: "claude-code",
			title: "limits",
			lastTurnOutcome: "answered",
			workspace: JSON.stringify({ layout: "unmapped", cwd: runDirFor(id), repos: [] }),
			...over,
		},
	});
	return id;
}

const row = async (id: string) => (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } });

/** One MCP call as the thread's agent; the tool's JSON answer. */
async function tool(threadId: string, name: string, args: Record<string, unknown>) {
	const gateway = await pl.gateway();
	const lease = await gateway.lease(threadId, `prismalens-${threadId.slice(0, 8)}`, undefined, {
		subject: "none",
	});
	const res = await gateway.serve(
		threadId,
		new Request(`http://gateway/api/mcp/runs/${threadId}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease?.token}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
		}),
	);
	const text = await res.text();
	const data = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}");
	const result = (JSON.parse(data) as { result: { content: { text: string }[]; isError?: boolean } }).result;
	// A read tool prefixes its JSON with a "treat this as data" line.
	const json = result.content[0]!.text.slice(result.content[0]!.text.indexOf("{"));
	return { isError: result.isError === true, body: JSON.parse(json) as Record<string, unknown> };
}

const wake = (id: string, reason: string) => tool(id, "pl_wakeup_schedule", { delaySeconds: 3600, reason });
const cron = (id: string, schedule: string, prompt: string) =>
	tool(id, "pl_cron_create", { schedule, prompt, recurring: true });

async function operatorMessage(id: string, seq: number, at: Date, messageId: string) {
	await (await pl.prisma()).threadEvent.create({
		data: {
			threadId: id,
			branchId: "main",
			seq,
			event: JSON.stringify({ kind: "operator_message", ts: at.toISOString(), messageId, text: "hello" }),
		},
	});
}

describe("pl_wakeup_schedule (#1334 L10)", () => {
	it("accepts 14 wakes in a day and keeps every one pending", async () => {
		const id = await thread({ lastPersonMessageAt: ago(1) });

		const answers: unknown[][] = [];
		for (let i = 1; i <= 14; i++) {
			const r = await wake(id, `re-time ${i}`);
			answers.push([r.isError, r.body.replacedEarlier]);
		}

		expect(answers).toEqual(Array.from({ length: 14 }, () => [false, undefined]));
		const pending = await (await pl.prisma()).threadWake.findMany({
			where: { threadId: id, kind: "agent", state: "pending" },
			orderBy: { createdAt: "asc" },
		});
		expect(pending.map((w) => w.reason)).toEqual(
			Array.from({ length: 14 }, (_, i) => `The wake you scheduled (pl_wakeup_schedule) is due: re-time ${i + 1}`),
		);
	});

	it("accepts a wake and a cron job though the person last wrote 30 days ago", async () => {
		const id = await thread({ lastPersonMessageAt: ago(30) });

		expect((await wake(id, "later")).isError).toBe(false);
		expect((await cron(id, "0 4 * * *", "nightly")).isError).toBe(false);
		const prisma = await pl.prisma();
		expect(await prisma.threadWake.count({ where: { threadId: id, kind: "agent" } })).toBe(1);
		expect(await prisma.cronJob.count({ where: { threadId: id } })).toBe(1);
	});
});

describe("when the person last wrote (#1334 L10)", () => {
	it("is stamped by the composer's send", async () => {
		const id = await thread({ lastPersonMessageAt: ago(30) });

		const before = Date.now();
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "still here", mode: "queue" } });
		const after = Date.now();

		const stamp = (await row(id)).lastPersonMessageAt!.getTime();
		expect(stamp >= before && stamp <= after).toBe(true);
		await pl.tick();
		await eventually(async () => (await row(id)).status, (s) => s === "completed", "the follow-up to end", 30_000);
	}, 60_000);

});

describe("cron settings (#1334 L10)", () => {
	const put = (cronSettings: Record<string, number>) =>
		pl.api<unknown>("/threads/settings", { method: "PUT", body: { settleAfterDays: 7, cron: cronSettings } });

	it("takes how long an agent's repeat lasts at any length from 1 day", async () => {
		expect(await put({ expiresDays: 1 })).toEqual({ settleAfterDays: 7, cron: { expiresDays: 1 } });
		expect(await put({ expiresDays: 4_000 })).toEqual({ settleAfterDays: 7, cron: { expiresDays: 4_000 } });
	});

	it("refuses 0 days with 400 and keeps the stored settings", async () => {
		const prisma = await pl.prisma();
		const value = JSON.stringify({ settleAfterDays: 7, cron: { expiresDays: 9 } });
		await prisma.setting.create({ data: { key: "threads.list", value } });

		await expect(put({ expiresDays: 0 })).rejects.toThrow(/→ 400/);

		expect((await prisma.setting.findUniqueOrThrow({ where: { key: "threads.list" } })).value).toBe(value);
	});

	it("ignores a stored job count and gap: pl_cron_create takes a job every minute past both", async () => {
		const prisma = await pl.prisma();
		const value = JSON.stringify({ settleAfterDays: 7, cron: { jobs: 1, minGapMinutes: 60 } });
		await prisma.setting.create({ data: { key: "threads.list", value } });
		const id = await thread({ lastPersonMessageAt: new Date() });

		expect((await cron(id, "* * * * *", "first")).isError).toBe(false);
		expect((await cron(id, "* * * * *", "second")).isError).toBe(false);
		expect(await prisma.cronJob.count({ where: { threadId: id } })).toBe(2);
	});
});

describe("pl_usage_read (#1334 L10)", () => {
	async function recorded() {
		const prisma = await pl.prisma();
		const claude = await thread({ harness: "claude-code" });
		const codex = await thread({ harness: "codex" });
		const add = (threadId: string, seq: number, event: unknown, createdAt = new Date()) =>
			prisma.threadEvent.create({
				data: { threadId, branchId: "main", seq, createdAt, event: JSON.stringify(event) },
			});
		const turn = (model: string, input: number) => ({
			kind: "turn_usage",
			usage: { inputTokens: input, outputTokens: 1, totalTokens: input + 1, model },
		});
		await add(claude, 1, turn("model-claude", 100));
		await add(codex, 1, turn("model-codex", 200));
		await add(codex, 2, turn("model-codex", 5000), ago(3));
		await add(claude, 2, { kind: "agent_quota", window: "daily", usedPercent: 40 });
		await add(codex, 3, { kind: "agent_quota", window: "daily", usedPercent: 70 });
		return claude;
	}

	interface Usage {
		range: string;
		agents: { agent: string; windows: { window: string; usedPercent: number }[] }[];
		totals: { tokens: { total: number } };
		threads: number;
		models: { model: string; agent: string }[];
	}

	/** Agents with a recorded window, so one installed on this machine but unused adds nothing. */
	const windows = (u: Usage) =>
		u.agents.filter((a) => a.windows.length).map((a) => [a.agent, a.windows.map((w) => w.usedPercent)]);

	it("answers the last 24 hours of recorded usage by default, and the wider range when asked, without a live limit read", async () => {
		const caller = await recorded();
		const live = vi.spyOn(pl.resolve<UsageService>(UsageService)!, "readLimits");

		const day = await tool(caller, "pl_usage_read", {});
		const body = day.body as unknown as Usage;

		expect(day.isError).toBe(false);
		expect(Object.keys(body).sort()).toEqual(["agents", "models", "range", "threads", "totals"]);
		expect(body.range).toBe("24h");
		expect(body.totals.tokens.total).toBe(302);
		expect(body.threads).toBe(2);
		expect(body.models.map((m) => [m.model, m.agent])).toEqual([
			["model-codex", "codex"],
			["model-claude", "claude-code"],
		]);
		expect(windows(body)).toEqual([
			["claude-code", [40]],
			["codex", [70]],
		]);

		const week = (await tool(caller, "pl_usage_read", { range: "7d" })).body as unknown as Usage;
		expect([week.range, week.totals.tokens.total]).toEqual(["7d", 5303]);
		expect(live.mock.calls).toEqual([]);
		live.mockRestore();
	});

	it("narrows both the agents and the models to the agent asked for", async () => {
		const caller = await recorded();

		const body = (await tool(caller, "pl_usage_read", { agent: "codex" })).body as unknown as Usage;

		expect(body.agents.map((a) => a.agent)).toEqual(["codex"]);
		expect(body.models.map((m) => [m.model, m.agent])).toEqual([["model-codex", "codex"]]);
		expect([body.totals.tokens.total, body.threads]).toEqual([201, 1]);
	});
});
