// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Phone push (#859) over a temp SQLite database: the outbox rides the state
 * change's transaction, a restart sends what was owed, payloads carry ids only.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { CanonicalEvent } from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 610 ms; 3x, rounded up to the second, at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-push-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const sent = vi.hoisted(() => ({
	calls: [] as Array<{ endpoint: string; payload: string }>,
	fail: null as null | { statusCode: number },
	during: null as null | ((payload: string) => Promise<void>),
}));

vi.mock("web-push", () => {
	class WebPushError extends Error {
		constructor(
			message: string,
			readonly statusCode: number,
		) {
			super(message);
		}
	}
	// web-push 4 is ESM with named exports only; there is no default export.
	return {
		WebPushError,
		generateVAPIDKeys: () => ({ publicKey: "pub-key", privateKey: "priv-key" }),
		sendNotification: vi.fn(async (sub: { endpoint: string }, payload: string) => {
			if (sent.fail) throw new WebPushError("gone", sent.fail.statusCode);
			await sent.during?.(payload);
			sent.calls.push({ endpoint: sub.endpoint, payload });
			return { statusCode: 201 };
		}),
	};
});

const { PrismaService } = await import("../../core/prisma/prisma.service.js");
const { InvestigationsService } = await import("../investigations/investigations.service.js");
const { PushService } = await import("./push.service.js");
const { createPairingLink, prismaPairingStore, redeemPairingLink } = await import("@prismalens/auth");

const INCIDENT_TEXT = "checkout-db disk full on prod-eu";

describe("PushService", () => {
	let prisma: InstanceType<typeof PrismaService>;
	let investigations: InstanceType<typeof InvestigationsService>;
	let deviceId: string;

	async function run(status = "running", kind = "report") {
		const last = await prisma.incident.findFirst({ orderBy: { number: "desc" } });
		const incident = await prisma.incident.create({
			data: { number: (last?.number ?? 0) + 1, title: INCIDENT_TEXT },
		});
		return prisma.investigation.create({
			data: { incidentId: incident.id, status, kind, title: INCIDENT_TEXT },
		});
	}

	function askEvent(askId: string, seq: number): CanonicalEvent {
		return {
			kind: "permission_ask",
			runId: randomUUID(),
			branchId: "main",
			path: [],
			seq,
			ts: new Date().toISOString(),
			askId,
			title: "rm -rf /var/lib/postgres",
			detail: null,
			toolKind: "execute",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
		} as CanonicalEvent;
	}

	function answerEvent(askId: string, seq: number, outcome: string): CanonicalEvent {
		return {
			kind: "permission_answer",
			runId: randomUUID(),
			branchId: "main",
			path: [],
			seq,
			ts: new Date().toISOString(),
			askId,
			outcome,
			title: "rm -rf /var/lib/postgres",
		} as CanonicalEvent;
	}

	beforeAll(async () => {
		const { resolveMigrationsDir, runMigrations } = await import("@prismalens/database/migrator");
		await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
		prisma = new PrismaService();
		await prisma.$connect();
		investigations = new InvestigationsService(prisma, {} as never, {} as never, {} as never, {} as never);
		const store = prismaPairingStore(prisma);
		const link = await createPairingLink(store, { label: "phone" });
		deviceId = (await redeemPairingLink(store, { token: link.token, name: "phone" })).device.id;
	}, 120_000);

	afterAll(async () => {
		await prisma?.$disconnect();
		rmSync(env.root, { recursive: true, force: true });
	});

	beforeEach(async () => {
		sent.calls.length = 0;
		sent.fail = null;
		sent.during = null;
		await prisma.pushOutbox.deleteMany({});
		await prisma.pushSubscription.deleteMany({});
		await prisma.setting.deleteMany({ where: { key: "attention.prefs" } });
	});

	const subscribe = (push: InstanceType<typeof PushService>) =>
		push.subscribe(deviceId, {
			endpoint: "https://push.example/sub/1",
			keys: { p256dh: "p256", auth: "auth" },
		});

	async function setAttentionPrefs(prefs: Record<string, unknown>) {
		await prisma.setting.upsert({
			where: { key: "attention.prefs" },
			update: { value: JSON.stringify(prefs), type: "json" },
			create: { key: "attention.prefs", value: JSON.stringify(prefs), type: "json" },
		});
	}

	it("writes a run_failed outbox row with the failure, and none when the write is refused", async () => {
		const failing = await run();
		await investigations.updateStatusInternal(failing.id, "failed", undefined, "boom");
		expect(await prisma.pushOutbox.findMany({ where: { investigationId: failing.id } })).toMatchObject([
			{ kind: "run_failed", deliveredAt: null },
		]);

		const cancelled = await run("cancelled");
		expect(await investigations.updateStatusInternal(cancelled.id, "failed")).toBeNull();
		expect(await prisma.pushOutbox.count({ where: { investigationId: cancelled.id } })).toBe(0);
	});

	it("owes one push for a failure, however often the failed write repeats", async () => {
		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed", undefined, "first");
		await investigations.updateStatusInternal(inv.id, "failed", undefined, "again");
		expect(await prisma.pushOutbox.count({ where: { investigationId: inv.id } })).toBe(1);
	});

	it("keeps a row pending while a push service errors, and settles it once the send lands", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed");
		sent.fail = { statusCode: 503 };
		await push.flush();
		const pending = await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } });
		expect(pending).toMatchObject({ deliveredAt: null, attempts: 1 });

		sent.fail = null;
		await prisma.pushOutbox.update({ where: { id: pending.id }, data: { createdAt: new Date(Date.now() - 60_000) } });
		await push.flush();
		expect(sent.calls).toHaveLength(1);
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } })).deliveredAt).not.toBeNull();
	});

	it("writes finding_ready with a completed report, and none for a chat's answer", async () => {
		const inv = await run();
		await investigations.writeResultWithRelations(inv.id, {
			incidentId: inv.incidentId,
			status: "completed",
			summary: "s",
		} as never);
		expect(await prisma.pushOutbox.findMany({ where: { investigationId: inv.id } })).toMatchObject([
			{ kind: "finding_ready" },
		]);

		const chat = await run("running", "chat");
		await investigations.writeResultWithRelations(chat.id, {
			incidentId: chat.incidentId,
			status: "completed",
			summary: "s",
		} as never);
		expect(await prisma.pushOutbox.count({ where: { investigationId: chat.id } })).toBe(0);
	});

	it("owes a push per waiting ask and per refused one; a duplicate event's transaction rolls its outbox row back", async () => {
		const inv = await run();
		const askId = randomUUID();
		const refused = randomUUID();
		await investigations.appendEvents(inv.id, [askEvent(askId, 1), answerEvent(refused, 2, "unattended")]);
		const replay = await investigations.appendEvents(inv.id, [askEvent(askId, 1)]);

		expect(replay.duplicates).toBe(1);
		const rows = await prisma.pushOutbox.findMany({
			where: { investigationId: inv.id },
			orderBy: { createdAt: "asc" },
		});
		expect(rows.map((r) => [r.kind, r.askId])).toEqual([
			["ask_waiting", askId],
			["ask_refused", refused],
		]);
	});

	it("a row deleted while its push is sent does not stop the pass: the next row is sent and settled in it (#1372)", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		const first = await run();
		await investigations.updateStatusInternal(first.id, "failed");
		const second = await run();
		await investigations.updateStatusInternal(second.id, "failed");
		const gone = await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: first.id } });
		// The thread is deleted mid-send, and its outbox row goes with it.
		sent.during = async (payload) => {
			if (JSON.parse(payload).id === gone.id) await prisma.pushOutbox.delete({ where: { id: gone.id } });
		};
		await expect(push.flush()).resolves.toBe(1);
		const kept = await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: second.id } });
		expect([sent.calls.length, kept.attempts, kept.deliveredAt === null]).toEqual([2, 1, false]);
	});

	it("after a restart, boot reconciliation sends what was not delivered, and only once", async () => {
		const before = new PushService(prisma);
		await subscribe(before);
		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed", undefined, "boom");
		// The process died before its tick: a new service boots.
		const after = new PushService(prisma);
		await after.onApplicationBootstrap();
		after.onApplicationShutdown();

		expect(sent.calls).toHaveLength(1);
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } })).deliveredAt).not.toBeNull();
		await after.flush();
		expect(sent.calls).toHaveLength(1);
		expect((await prisma.pushSubscription.findFirstOrThrow()).lastDeliveryAt).not.toBeNull();
	});

	it("a payload carries ids only, never the incident's text", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		const inv = await run();
		const askId = randomUUID();
		await investigations.appendEvents(inv.id, [askEvent(askId, 1)]);
		await push.flush();

		const [call] = sent.calls;
		expect(call?.payload).not.toContain(INCIDENT_TEXT);
		expect(call?.payload).not.toContain("rm -rf");
		const payload = JSON.parse(call?.payload ?? "{}");
		expect(Object.keys(payload).sort()).toEqual(["askId", "id", "investigationId", "kind"]);
		expect(payload).toMatchObject({ kind: "ask_waiting", investigationId: inv.id, askId });
		// The words come from this instance when the device asks, with fixed privacy-safe copy.
		const words = await push.notification(payload.id);
		expect(words.title).toBe("PrismaLens");
		expect(words.body).toBe("A thread needs your answer.");
		expect(JSON.stringify(words)).not.toContain(INCIDENT_TEXT);
		expect(JSON.stringify(words)).not.toContain("rm -rf");
		expect(words.url).toBe(`/incidents/${inv.incidentId}/conversation?thread=${inv.id}`);
	});

	it.each([
		["finding_ready", null, ""],
		["ask_waiting", "ask + next", "?ask=ask%20%2B%20next"],
	])("links a plain run's %s push to its thread", async (kind, askId, suffix) => {
		const push = new PushService(prisma);
		const inv = await prisma.investigation.create({ data: { status: "running" } });
		const row = await prisma.pushOutbox.create({
			data: { kind, investigationId: inv.id, askId },
		});
		expect((await push.notification(row.id)).url).toBe(
			`/threads/${inv.id}${suffix}`,
		);
	});

	it.each([
		["ask_waiting", "A thread needs your answer."],
		["ask_refused", "A thread needs approval."],
		["finding_ready", "A thread finished."],
		["run_failed", "A thread failed."],
	] as const)(
		"words %s for an incident run with fixed privacy-safe copy and preserves its url",
		async (kind, expectedBody) => {
			const push = new PushService(prisma);
			const inv = await run();
			const askId = kind === "ask_waiting" || kind === "ask_refused" ? randomUUID() : null;
			if (askId) {
				const event =
					kind === "ask_waiting" ? askEvent(askId, 1) : answerEvent(askId, 1, "unattended");
				await investigations.appendEvents(inv.id, [event]);
			}
			const row = await prisma.pushOutbox.create({
				data: { kind, investigationId: inv.id, askId },
			});
			const words = await push.notification(row.id);
			expect(words).toMatchObject({
				title: "PrismaLens",
				body: expectedBody,
				url: `/incidents/${inv.incidentId}/conversation?thread=${inv.id}`,
			});
			const serialized = JSON.stringify(words);
			expect(serialized).not.toContain(INCIDENT_TEXT);
			expect(serialized).not.toContain("rm -rf");
			expect(serialized).not.toContain("postgres");
		},
	);

	it.each([
		["ask_waiting", randomUUID(), "A thread needs your answer."],
		["ask_refused", randomUUID(), "A thread needs approval."],
		["finding_ready", null, "A thread finished."],
		["run_failed", null, "A thread failed."],
	] as const)(
		"words %s for a run that was deleted with fixed copy and root url",
		async (kind, askId, expectedBody) => {
			const push = new PushService(prisma);
			const row = await prisma.pushOutbox.create({
				data: { kind, investigationId: randomUUID(), askId },
			});
			expect(await push.notification(row.id)).toMatchObject({
				title: "PrismaLens",
				body: expectedBody,
				url: "/",
			});
		},
	);

	it("words a push for a scheduled run with no incident using fixed copy without schedule or run text", async () => {
		const push = new PushService(prisma);
		const service = await prisma.service.create({ data: { name: `checkout-${randomUUID()}` } });
		const schedule = await prisma.schedule.create({
			data: {
				name: "Nightly checkout check",
				serviceId: service.id,
				brief: "look for disk pressure",
				recurrence: "{}",
				harness: "claude",
				bindingsHash: "h",
			},
		});
		const inv = await prisma.investigation.create({
			data: { serviceId: service.id, scheduleId: schedule.id, status: "running", title: "Disk pressure sweep" },
		});
		await investigations.updateStatusInternal(inv.id, "failed");
		const row = await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } });
		const words = await push.notification(row.id);
		expect(words).toMatchObject({
			title: "PrismaLens",
			body: "A thread failed.",
			url: `/threads/${inv.id}`,
		});
		const serialized = JSON.stringify(words);
		expect(serialized).not.toContain("Disk pressure sweep");
		expect(serialized).not.toContain("Nightly checkout check");
		expect(serialized).not.toContain("look for disk pressure");
		expect((await push.askState(inv.id, randomUUID())).incidentId).toBeNull();
	});

	it("marks a subscription the push service dropped as expired, and stops sending to it", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		sent.fail = { statusCode: 410 };
		const health = await push.sendTest(deviceId);
		expect(health.state).toBe("expired");
		expect(health.lastError).toContain("410");

		sent.fail = null;
		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed");
		await push.flush();
		expect(sent.calls).toHaveLength(0);
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } })).deliveredAt).not.toBeNull();

		// Turning push on again clears it.
		expect((await subscribe(push)).state).toBe("active");
	});

	it("a deep link resolves its own ask to its real state, not the current one", async () => {
		const push = new PushService(prisma);
		const inv = await run();
		const [answered, timedOut, refused, waiting, stopped] = Array.from({ length: 5 }, () => randomUUID());
		await investigations.appendEvents(inv.id, [
			askEvent(answered, 1),
			answerEvent(answered, 2, "approved"),
			askEvent(timedOut, 3),
			answerEvent(timedOut, 4, "timed_out"),
			answerEvent(refused, 5, "unattended"),
			askEvent(stopped, 6),
			answerEvent(stopped, 7, "stopped"),
			askEvent(waiting, 8),
		]);
		const state = async (askId: string) => (await push.askState(inv.id, askId)).state;

		expect(await state(answered)).toBe("answered");
		expect(await state(timedOut)).toBe("timed_out");
		expect(await state(refused)).toBe("needed_approval");
		expect(await state(stopped)).toBe("run_ended");
		expect(await state(waiting)).toBe("waiting");
		expect(await state(randomUUID())).toBe("unknown");
		expect((await push.askState(inv.id, refused)).title).toBe("rm -rf /var/lib/postgres");

		await prisma.investigation.update({ where: { id: inv.id }, data: { status: "completed" } });
		expect(await state(waiting)).toBe("run_ended");
	});

	it("suppresses automatic thread pushes when attention.prefs groups.threads is off, settles without replay, and keeps manual test", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "off", pullRequests: "background", projects: "background", app: "always" },
		});

		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed", undefined, "boom");
		await push.flush();
		expect(sent.calls).toHaveLength(0);
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } })).deliveredAt).not.toBeNull();

		// Re-enabling threads must not replay already-settled rows.
		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "background", pullRequests: "background", projects: "background", app: "always" },
		});
		await push.flush();
		expect(sent.calls).toHaveLength(0);

		// Manual test push bypasses thread suppression even when threads are off.
		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "off", pullRequests: "background", projects: "background", app: "always" },
		});
		const health = await push.sendTest(deviceId);
		expect(health.state).toBe("active");
		expect(sent.calls).toHaveLength(1);
	});

	it("suppresses automatic thread pushes when attention.prefs has legacy mode off and never replays on re-enable", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		await setAttentionPrefs({
			mode: "off",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "background", pullRequests: "background", projects: "background", app: "always" },
		});

		const inv = await run();
		await investigations.updateStatusInternal(inv.id, "failed", undefined, "boom");
		await push.flush();
		expect(sent.calls).toHaveLength(0);
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: inv.id } })).deliveredAt).not.toBeNull();

		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "background", pullRequests: "background", projects: "background", app: "always" },
		});
		await push.flush();
		expect(sent.calls).toHaveLength(0);
	});

	it("suppresses ask pushes when attention.prefs events.needsYou is false without replay, while allowing failed pushes", async () => {
		const push = new PushService(prisma);
		await subscribe(push);
		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: false, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "background", pullRequests: "background", projects: "background", app: "always" },
		});

		const askInv = await run();
		await investigations.appendEvents(askInv.id, [askEvent(randomUUID(), 1)]);
		const failInv = await run();
		await investigations.updateStatusInternal(failInv.id, "failed", undefined, "boom");
		await push.flush();

		expect(sent.calls).toHaveLength(1);
		expect(JSON.parse(sent.calls[0]?.payload ?? "{}")).toMatchObject({
			kind: "run_failed",
			investigationId: failInv.id,
		});
		expect((await prisma.pushOutbox.findFirstOrThrow({ where: { investigationId: askInv.id } })).deliveredAt).not.toBeNull();

		await setAttentionPrefs({
			mode: "notifications",
			events: { needsYou: true, finished: true, failed: true },
			when: "unfocused",
			groups: { threads: "background", pullRequests: "background", projects: "background", app: "always" },
		});
		await push.flush();
		expect(sent.calls).toHaveLength(1);
	});
});
