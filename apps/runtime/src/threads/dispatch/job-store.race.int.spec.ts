// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One job row serves every run of a thread, so a claim, an end or a hand-back that arrives late
 * must not touch the run queued after it. Real SQLite; each case acts at the exact step it races.
 */
import { rmSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // plain row writes; at least 5 s (#1154)

const env = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-job-race-"));
	process.env.PRISMALENS_HOME = path.join(root, "data");
	return { root };
});

const { PrismaService } = await import("../../store/prisma/prisma.service.js");
const { PrismaJobStore, rootOf } = await import("./job-store.js");
type Delegate = ConstructorParameters<typeof PrismaJobStore>[0];

let prisma: InstanceType<typeof PrismaService>;
let threadId: string;

beforeAll(async () => {
	const { getConfig } = await import("../../host/config/index.js");
	if (!getConfig().PRISMALENS_DB_URL.includes(env.root))
		throw new Error(`refusing to run: the config was read first (${getConfig().PRISMALENS_DB_URL})`);
	const { runMigrations } = await import("../../store/migrator/index.js");
	await runMigrations({ log: () => {} });
	prisma = new PrismaService();
}, 60_000);

afterAll(async () => {
	await prisma?.$disconnect();
	try {
		rmSync(env.root, { recursive: true, force: true, maxRetries: 3 });
	} catch {
		// Windows file lock
	}
});

beforeEach(async () => {
	await prisma.job.deleteMany();
	await prisma.thread.deleteMany();
	threadId = (await prisma.thread.create({ data: { harness: "opencode", status: "pending" } })).id;
});

const store = () => new PrismaJobStore(prisma.job as unknown as Delegate);
const ask = (text: string) => ({
	threadId,
	payload: JSON.stringify({ threadId, text, turn: { id: `turn-${text}`, retries: 0 } }),
	priority: 3,
});
const textOf = (payload: string) => (JSON.parse(payload) as { text: string }).text;
const row = () => prisma.job.findUniqueOrThrow({ where: { threadId } });
/** Well after anything enqueued in the test. */
const later = () => new Date(Date.now() + 60_000);

/** The jobs table, with `between` run after the claim read its candidates and before it takes one. */
function pausedClaim(between: () => Promise<unknown>): Delegate {
	const jobs = prisma.job as unknown as Delegate;
	let once = true;
	return {
		create: (a) => jobs.create(a),
		findUnique: (a) => jobs.findUnique(a),
		updateMany: (a) => jobs.updateMany(a),
		findMany: async (a) => {
			const rows = await jobs.findMany(a);
			if (once) {
				once = false;
				await between();
			}
			return rows;
		},
	};
}

describe("a job queued again while it is claimed", () => {
	it("is never started with the payload of the run that was cancelled", async () => {
		await store().enqueue(ask("first"));
		const claiming = new PrismaJobStore(
			pausedClaim(async () => {
				await store().cancelIfPending(threadId);
				await store().enqueue(ask("second"));
			}),
		);

		const claimed = await claiming.claim("loop", 1, later());

		// Taking nothing is right too: the next pass reads the new job.
		expect(claimed.map((j) => textOf(j.payload)).filter((t) => t !== "second")).toEqual([]);
		const next = claimed.length ? claimed : await store().claim("loop", 1, later());
		expect(next.map((j) => textOf(j.payload))).toEqual(["second"]);
	});
});

describe("a run that lost its job", () => {
	/** The first run is claimed and cancelled as orphaned; the thread's next run is claimed by the same loop. */
	async function replaced() {
		await store().enqueue(ask("first"));
		const [first] = await store().claim("loop", 1, later());
		await store().cancelOrphanedRun(threadId);
		await store().enqueue(ask("second"));
		const [second] = await store().claim("loop", 1, later());
		expect([first, second].map((j) => textOf(j?.payload ?? "{}"))).toEqual(["first", "second"]);
		return first as NonNullable<typeof first>;
	}

	it("cannot end the run that has it now", async () => {
		const first = await replaced();

		// The claim itself is passed, so the store can tell the two runs of one row apart.
		const ended = await store().complete(first, "succeeded");

		expect(ended).toBe(false);
		expect(await row()).toMatchObject({ status: "running", finishedAt: null });
	});

	it("cannot hand back the run that has it now", async () => {
		const first = await replaced();

		const back = await store().release(first);

		expect(back).toBe(false);
		expect(await row()).toMatchObject({ status: "running", attempts: 1 });
	});
});

describe("what a stop of a thread means", () => {
	const at = async (root: string) => {
		await prisma.job.update({ where: { threadId }, data: { root } });
	};
	const now = async () => rootOf(await row(), threadId);

	it("is the message the job starts, then the one its run went on to, kept by an automatic retry and dropped by a new message", async () => {
		await store().enqueue(ask("first"));
		expect(await now()).toBe("turn-first");
		await store().claim("loop", 1, later());
		await at("message-2");
		await store().cancelOrphanedRun(threadId);

		await store().enqueue({ ...ask("first"), payload: ask("first").payload.replace('"retries":0', '"retries":1') });
		expect(await now()).toBe("message-2");

		await store().cancelIfPending(threadId);
		await store().enqueue(ask("second"));
		expect(await now()).toBe("turn-second");
	});

	it("stays the message a resume goes on with, though its turn is a new one", async () => {
		await store().enqueue(ask("first"));
		await store().claim("loop", 1, later());
		await store().cancelOrphanedRun(threadId);
		await store().enqueue({ ...ask("resumed"), continues: true });
		expect(await now()).toBe("turn-first");

		await store().claim("loop", 1, later());
		await at("message-2");
		await store().cancelOrphanedRun(threadId);
		await store().enqueue({ ...ask("resumed-again"), continues: true });
		expect(await now()).toBe("message-2");
	});

	it("is the queued message a job was started for", async () => {
		const job = ask("first");
		await store().enqueue({ ...job, payload: JSON.stringify({ ...JSON.parse(job.payload), opensWith: "message-1" }) });
		expect(await now()).toBe("message-1");
	});

	it("cancels a job only while it is still that turn's", async () => {
		await store().enqueue(ask("second"));
		expect(await store().cancelIfPending(threadId, "turn-first")).toBe(false);
		expect((await row()).status).toBe("pending");
		await store().claim("loop", 1, later());
		expect(await store().cancelOrphanedRun(threadId, "turn-first")).toBe(false);
		expect((await row()).status).toBe("running");
		expect(await store().cancelOrphanedRun(threadId, "turn-second")).toBe(true);
		expect((await row()).status).toBe("cancelled");
	});
});
