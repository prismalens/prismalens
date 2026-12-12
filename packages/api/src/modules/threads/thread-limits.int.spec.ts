// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The lifted thread limits, through the routes and the agent's own tools (#1334 L10). */
import { randomUUID } from "node:crypto";
import { CRON_LIMIT_DEFAULTS } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { runDirFor } from "../../infrastructure/dispatch/investigation-run.js";
import { InvestigationsService } from "../investigations/investigations.service.js";
import { UsageService } from "../usage/usage.service.js";
import { lastPersonMessageAt } from "./person-clock.js";
import { ThreadWatchesService } from "./thread-watches.service.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 15_000 }); // 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();
const DAY = 24 * 60 * 60_000;
const SILENT = {
	error: "disabled",
	message: "The user has not written in this thread for 7 days.",
	next: "Ask the user to keep this running.",
};

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

beforeEach(async () => {
	const prisma = await pl.prisma();
	await prisma.investigation.deleteMany();
	await prisma.setting.deleteMany({ where: { key: "threads.list" } });
});

const ago = (days: number) => new Date(Date.now() - days * DAY);

async function thread(over: Record<string, unknown> = {}) {
	const id = randomUUID();
	await (await pl.prisma()).investigation.create({
		data: {
			id,
			kind: "chat",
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

const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });

/** One MCP call as the thread's agent; the tool's JSON answer. */
async function tool(threadId: string, name: string, args: Record<string, unknown>) {
	const gateway = await pl.gateway();
	const lease = await gateway.lease(threadId, `prismalens-${threadId.slice(0, 8)}`, undefined, undefined, {
		subject: "none",
		owes: "answer",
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
	await (await pl.prisma()).investigationEvent.create({
		data: {
			investigationId: id,
			branchId: "main",
			seq,
			event: JSON.stringify({ kind: "operator_message", ts: at.toISOString(), messageId, text: "hello" }),
		},
	});
}

describe("pl_wakeup_schedule (#1334 L10)", () => {
	it("accepts 14 wakes in a day, keeping only the last one pending", async () => {
		const id = await thread({ lastPersonMessageAt: ago(1) });

		const answers: unknown[][] = [];
		for (let i = 1; i <= 14; i++) {
			const r = await wake(id, `re-time ${i}`);
			answers.push([r.isError, r.body.replacedEarlier]);
		}

		expect(answers).toEqual([[false, false], ...Array.from({ length: 13 }, () => [false, true])]);
		const pending = await (await pl.prisma()).threadWake.findMany({
			where: { investigationId: id, kind: "agent", state: "pending" },
		});
		expect(pending.map((w) => w.reason)).toEqual(["The wake you scheduled (pl_wakeup_schedule) is due: re-time 14"]);
	});

	it("refuses as disabled once the person last wrote more than 7 days ago, as does pl_cron_create", async () => {
		const id = await thread({ lastPersonMessageAt: ago(8) });

		expect(await wake(id, "later")).toEqual({ isError: true, body: SILENT });
		expect(await cron(id, "0 4 * * *", "nightly")).toEqual({ isError: true, body: SILENT });
		const prisma = await pl.prisma();
		expect(await prisma.threadWake.count({ where: { investigationId: id } })).toBe(0);
		expect(await prisma.cronJob.count({ where: { investigationId: id } })).toBe(0);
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

	it("is read once from the record for a thread with no stamp: the latest message no wake sent, then kept", async () => {
		const id = await thread({ createdAt: ago(40) });
		const prisma = await pl.prisma();
		const sent = await prisma.threadWake.create({
			data: { investigationId: id, kind: "cron", at: ago(1), reason: "fire", payload: "{}", state: "done" },
		});
		const person = ago(2);
		await operatorMessage(id, 1, ago(20), "m-old");
		await operatorMessage(id, 2, person, "m-person");
		await operatorMessage(id, 3, ago(1), sent.id);

		expect((await wake(id, "first")).isError).toBe(false);
		expect((await row(id)).lastPersonMessageAt).toEqual(person);

		await operatorMessage(id, 4, new Date(), "m-later");
		expect((await wake(id, "second")).isError).toBe(false);
		expect((await row(id)).lastPersonMessageAt).toEqual(person);
	});

	it("finds the person's message behind 51 wake deliveries, and does not refuse the wake as silent", async () => {
		const id = await thread({ createdAt: ago(40) });
		const prisma = await pl.prisma();
		const person = ago(2);
		await operatorMessage(id, 1, person, "m-person");
		// Seeded: an unstamped thread is only a pre-stamp record, which no product route writes now.
		const wakeIds = Array.from({ length: 51 }, () => randomUUID());
		await prisma.threadWake.createMany({
			data: wakeIds.map((wakeId) => ({
				id: wakeId,
				investigationId: id,
				kind: "cron",
				at: ago(1),
				reason: "fire",
				payload: "{}",
				state: "done",
			})),
		});
		for (const [i, wakeId] of wakeIds.entries()) await operatorMessage(id, i + 2, ago(1), wakeId);

		const answer = await wake(id, "after many fires");

		expect((await row(id)).lastPersonMessageAt).toEqual(person);
		expect(answer.isError).toBe(false);
	});

	it("falls back to the thread's start when the record holds no person's message, and stores it", async () => {
		const created = ago(8);
		const id = await thread({ createdAt: created });

		expect(await cron(id, "0 4 * * *", "nightly")).toEqual({ isError: true, body: SILENT });
		expect((await row(id)).lastPersonMessageAt).toEqual(created);
	});
});

/** The app's database, with a person's send stamping the thread just before the fallback write lands. */
async function racingPrisma(threadId: string) {
	const real = await pl.prisma();
	const person = pl.resolve<InvestigationsService>(InvestigationsService)!;
	const race: { stamp: Date | null } = { stamp: null };
	const prisma = {
		investigation: {
			findUnique: real.investigation.findUnique.bind(real.investigation),
			updateMany: async (args: Parameters<typeof real.investigation.updateMany>[0]) => {
				if (!race.stamp) {
					await person.personSpoke(threadId);
					race.stamp = (await row(threadId)).lastPersonMessageAt;
				}
				return real.investigation.updateMany(args);
			},
		},
		threadWake: real.threadWake,
		investigationEvent: real.investigationEvent,
		prDelivery: real.prDelivery,
	};
	return { prisma, race };
}

describe("the person clock under a concurrent send (#1334 L10)", () => {
	it("returns the person's new stamp, not the older time read from the record", async () => {
		const id = await thread({ createdAt: ago(40) });
		const { prisma, race } = await racingPrisma(id);

		const spoke = await lastPersonMessageAt(prisma as never, id);

		expect(race.stamp!.getTime()).toBeGreaterThan(Date.now() - 60_000);
		expect(spoke).toEqual(race.stamp);
		expect((await row(id)).lastPersonMessageAt).toEqual(race.stamp);
	});

	it("does not refuse pl_wakeup_schedule as silent when the person wrote during the check", async () => {
		const id = await thread({ createdAt: ago(40) });
		const { prisma, race } = await racingPrisma(id);
		const watches = pl.resolve<ThreadWatchesService>(ThreadWatchesService)! as unknown as { prisma: unknown };
		const real = watches.prisma;
		// Only the clock check reads through the racing client; the wake is stored as usual.
		let answer: Awaited<ReturnType<typeof tool>>;
		watches.prisma = new Proxy(real as object, {
			get: (target, key) => (key in prisma ? prisma[key as keyof typeof prisma] : Reflect.get(target, key)),
		});
		try {
			answer = await wake(id, "just wrote");
		} finally {
			watches.prisma = real;
		}

		expect(race.stamp!.getTime()).toBeGreaterThan(Date.now() - 60_000);
		expect(answer.body.error).toBeUndefined();
		expect(answer.isError).toBe(false);
	});
});

describe("cron limits are settings (#1334 L10)", () => {
	const put = (cronLimits: Record<string, number>) =>
		pl.api<unknown>("/threads/settings", { method: "PUT", body: { settleAfterDays: 7, cron: cronLimits } });
	const get = () => pl.api<unknown>("/threads/settings");

	it("PUT /threads/settings merges per key and takes each end of every range", async () => {
		expect(CRON_LIMIT_DEFAULTS).toEqual({ jobs: 50, minGapMinutes: 5, expiresDays: 30 });
		await put({ minGapMinutes: 12, expiresDays: 9 });
		const merged = { settleAfterDays: 7, cron: { jobs: 20, minGapMinutes: 12, expiresDays: 9 } };
		expect(await put({ jobs: 20 })).toEqual(merged);
		expect(await get()).toEqual(merged);

		const top = { jobs: 200, minGapMinutes: 1440, expiresDays: 365 };
		expect(await put(top)).toEqual({ settleAfterDays: 7, cron: top });
		const bottom = { jobs: 1, minGapMinutes: 1, expiresDays: 1 };
		expect(await put(bottom)).toEqual({ settleAfterDays: 7, cron: bottom });
	});

	it.each<[string, Record<string, number>]>([
		["jobs 0", { jobs: 0 }],
		["jobs 201", { jobs: 201 }],
		["minGapMinutes 0", { minGapMinutes: 0 }],
		["minGapMinutes 1441", { minGapMinutes: 1441 }],
		["expiresDays 0", { expiresDays: 0 }],
		["expiresDays 366", { expiresDays: 366 }],
	])("PUT /threads/settings refuses %s with 400 and keeps the stored settings", async (_input, bad) => {
		const prisma = await pl.prisma();
		const value = JSON.stringify({ settleAfterDays: 7, cron: { jobs: 20, minGapMinutes: 12, expiresDays: 9 } });
		await prisma.setting.create({ data: { key: "threads.list", value } });

		await expect(put(bad)).rejects.toThrow(/→ 400/);

		expect((await prisma.setting.findUniqueOrThrow({ where: { key: "threads.list" } })).value).toBe(value);
	});

	it("pl_cron_create holds the defaults: 5 minutes apart, a 30-day expiry, and no 51st job", async () => {
		const id = await thread({ lastPersonMessageAt: new Date() });
		const prisma = await pl.prisma();

		expect(await cron(id, "*/4 * * * *", "too close")).toEqual({
			isError: true,
			body: {
				error: "invalid_input",
				message: "Fires must be at least 5 minutes apart.",
				next: "Pass five cron fields in the host's time zone, at least 5 minutes apart.",
			},
		});
		expect((await cron(id, "*/5 * * * *", "close enough")).isError).toBe(false);
		const [first] = await prisma.cronJob.findMany({ where: { investigationId: id } });
		expect(first!.expiresAt!.getTime() - first!.createdAt.getTime()).toBeGreaterThan(30 * DAY - 1000);
		expect(first!.expiresAt!.getTime() - first!.createdAt.getTime()).toBeLessThan(30 * DAY + 1000);

		await prisma.cronJob.createMany({
			data: Array.from({ length: 48 }, (_, i) => ({
				investigationId: id,
				name: `seeded ${i}`,
				schedule: "0 4 * * *",
				prompt: "p",
				recurring: true,
				nextAt: new Date(Date.now() + DAY),
			})),
		});
		expect((await cron(id, "0 5 * * *", "the fiftieth")).isError).toBe(false);
		expect(await cron(id, "0 6 * * *", "the fifty-first")).toEqual({
			isError: true,
			body: {
				error: "limit_reached",
				message: "This thread already has 50 cron jobs, its limit.",
				next: "Delete one with `pl_cron_delete`.",
			},
		});
		expect(await prisma.cronJob.count({ where: { investigationId: id } })).toBe(50);
	});

	it("applies changed settings on the next pl_cron_create", async () => {
		const id = await thread({ lastPersonMessageAt: new Date() });
		expect((await cron(id, "*/5 * * * *", "before")).isError).toBe(false);

		await put({ jobs: 2, minGapMinutes: 10, expiresDays: 2 });

		expect(await cron(id, "*/5 * * * *", "too close now")).toEqual({
			isError: true,
			body: {
				error: "invalid_input",
				message: "Fires must be at least 10 minutes apart.",
				next: "Pass five cron fields in the host's time zone, at least 10 minutes apart.",
			},
		});
		expect((await cron(id, "0 4 * * *", "second")).isError).toBe(false);
		expect(await cron(id, "0 5 * * *", "third")).toEqual({
			isError: true,
			body: {
				error: "limit_reached",
				message: "This thread already has 2 cron jobs, its limit.",
				next: "Delete one with `pl_cron_delete`.",
			},
		});
		const second = await (await pl.prisma()).cronJob.findFirstOrThrow({
			where: { investigationId: id, prompt: "second" },
		});
		const lived = second.expiresAt!.getTime() - second.createdAt.getTime();
		expect(lived > 2 * DAY - 1000 && lived < 2 * DAY + 1000).toBe(true);
	});
});

describe("pl_usage_read (#1334 L10)", () => {
	async function recorded() {
		const prisma = await pl.prisma();
		const claude = await thread({ harness: "claude-code" });
		const codex = await thread({ harness: "codex" });
		const add = (investigationId: string, seq: number, event: unknown, createdAt = new Date()) =>
			prisma.investigationEvent.create({
				data: { investigationId, branchId: "main", seq, createdAt, event: JSON.stringify(event) },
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
