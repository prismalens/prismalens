// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";
import { addAgentWake, addFarSchedule, aroundNextLineHold, aroundNextStopMark, beforeNextSend, readThreadRow, readWaitingRows, readWake, runWakePass, scheduleIsHeld } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 45_000 });

const pl = new ScenarioApp();
const { thread, set, call } = threadKit(pl);

beforeAll(async () => {
	await pl.boot();
}, 120_000);
afterAll(async () => {
	await pl.dispose();
}, 120_000);

const made: string[] = [];
/** A word that names one message, to hold its turn and let it go. */
const word = () => {
	const key = `w-${randomUUID().slice(0, 8)}`;
	made.push(key);
	return key;
};
const release = (key: string) => releaseRun(key, pl.fakeState);
afterEach(() => {
	vi.restoreAllMocks();
	for (const key of made.splice(0)) release(key);
});

/** How many prompts that hold `key` reached the agent; the thread namer's aside. */
function prompts(key: string): number {
	try {
		return readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8")
			.split("\n")
			.filter((l) => l.includes(key) && !l.includes("You name threads.")).length;
	} catch {
		return 0;
	}
}
const prompted = (key: string, n = 1) =>
	eventually(async () => prompts(key), (got) => got >= n, `prompt ${n} of ${key}`, 20_000);

const row = (id: string) => readThreadRow(pl, id);
const ends = (id: string, status: string) =>
	eventually(() => pl.thread(id), (t) => t.status === status, `thread ${id} to end ${status}`, 20_000);

async function start(session: string, key: string, harness = "opencode") {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: `Look at the pool fake-session:${session} ${key}`,
			harness,
			accessLevel: "supervised",
		},
	});
	await prompted(key);
	return threadId;
}
const queue = (id: string, text: string) =>
	pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "queue" } });
const now = (id: string, text: string) =>
	pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode: "now" } });

/** What the page's Stop is shown for. */
const shown = async (id: string) =>
	(await pl.api<{ rootRequestId?: string | null }>(threadPath(id))).rootRequestId;
/** The button pressed for `rootRequestId`, whatever runs by now. */
async function press(id: string, rootRequestId?: string | null) {
	const res = await pl.fetchAs("POST", `${threadPath(id)}/cancel`, { rootRequestId });
	const { message, data } = (await res.json()) as { message?: string; data?: unknown };
	return { status: res.status, message, data };
}
/** A wake the thread's agent set for much later. */
const later = (threadId: string, at = "2099-01-01T00:00:00Z") => addAgentWake(pl, threadId, at);
/** `held`: a Stop keeps it from starting a turn. */
const wakeState = async (id: string) => {
	const { state, stoppedAt } = await readWake(pl, id);
	return stoppedAt ? "held" : state;
};
/** A schedule on the thread, not due for years. */
const scheduled = (threadId: string) => addFarSchedule(pl, threadId);
const jobHeld = (id: string) => scheduleIsHeld(pl, id);
const finished = (disposition: string) => ({
	status: 409,
	message: "That message has already finished.",
	data: { disposition },
});

describe("A late Stop", () => {
	it("leaves the next message running and the schedules on; that message's own Stop holds them", async () => {
		const [first, next] = [word(), word()];
		const id = await start("queue-held", first);
		const wake = await later(id);
		const job = await scheduled(id);
		await queue(id, `Then ${next}`);
		const before = await shown(id);
		release(first);
		await prompted(next);

		expect(await press(id, before)).toEqual(finished("superseded"));

		expect(await row(id)).toMatchObject({ status: "running", stopRequestedAt: null, pausedAt: null });
		expect([await wakeState(wake), await jobHeld(job)]).toEqual(["pending", false]);
		const own = await shown(id);
		expect(own).toEqual(expect.any(String));
		expect(own).not.toBe(before);
		expect((await press(id, own)).status).toBe(200);
		await ends(id, "cancelled");
		expect([await wakeState(wake), await jobHeld(job)]).toEqual(["held", true]);
	});

	it("without a message named, stops whatever runs", async () => {
		const [first, next] = [word(), word()];
		const id = await start("queue-held", first);
		await queue(id, `Then ${next}`);
		release(first);
		await prompted(next);

		expect((await press(id)).status).toBe(200);
		await ends(id, "cancelled");
	});
});

describe("The message a Stop names", () => {
	it("is the same after its agent exited and PrismaLens took it up again", async () => {
		const key = word();
		const id = await start("exit-then-hold", key, "claude-code");
		const before = await shown(id);
		release(key);
		await prompted(key, 2);

		expect(before).toEqual(expect.any(String));
		expect(await shown(id)).toBe(before);
		expect((await press(id, before)).status).toBe(200);
		await ends(id, "cancelled");
	});

	it("is over once the thread ended: a press changes nothing and the thread shows none", async () => {
		const key = word();
		const id = await start("queue-held", key);
		const before = await shown(id);
		release(key);
		await ends(id, "completed");

		expect(await press(id, before)).toEqual(finished("settled"));
		expect((await row(id)).status).toBe("completed");
		expect(await shown(id)).toBeNull();
	});

	it("is over when the thread ends as the Stop arrives: its wake, its schedule and its line stay as they were", async () => {
		const key = word();
		const id = await start("queue-held", key);
		const before = await shown(id);
		const wake = await later(id);
		const job = await scheduled(id);
		aroundNextLineHold(pl, async (hold) => {
			release(key);
			await ends(id, "completed");
			return hold();
		});

		expect(await press(id, before)).toEqual(finished("settled"));

		expect(await row(id)).toMatchObject({ status: "completed", stopRequestedAt: null, pausedAt: null });
		expect([await wakeState(wake), await jobHeld(job)]).toEqual(["pending", false]);
	});

	it("is over when the next message starts before the Stop is written: that one runs, with no Stop on it", async () => {
		const [first, next] = [word(), word()];
		const id = await start("queue-held", first);
		const before = await shown(id);
		// Send now goes past the hold the Stop just set.
		aroundNextStopMark(pl, async (mark) => {
			await now(id, `Then ${next}`);
			await prompted(next);
			return mark();
		});

		expect(await press(id, before)).toEqual(finished("superseded"));

		expect(await row(id)).toMatchObject({ status: "running", stopRequestedAt: null });
		const own = await shown(id);
		expect(own).toEqual(expect.any(String));
		expect(own).not.toBe(before);
		expect((await press(id, own)).status).toBe(200);
		await ends(id, "cancelled");
	});

	it("stops with its agent's wakes: they are held by the time the line is", async () => {
		const key = word();
		const id = await start("queue-held", key);
		const wake = await later(id);
		let whenHeld: string | undefined;
		aroundNextLineHold(pl, async (hold) => {
			const held = await hold();
			whenHeld = await wakeState(wake);
			return held;
		});

		expect((await press(id, await shown(id))).status).toBe(200);

		expect(whenHeld).toBe("held");
		await ends(id, "cancelled");
	});

	it("is also on the card of the thread that started it, while it runs", async () => {
		const key = word();
		const child = await start("queue-held", key);
		const me = await thread("Starter");
		await set(child, { parentId: me });
		const onCard = async () =>
			(
				await pl.api<{ started: { rootRequestId?: string | null }[] }>(`${threadPath(me)}/links`)
			).started.map((t) => t.rootRequestId);
		expect(await onCard()).toEqual([await shown(child)]);

		release(key);
		await ends(child, "completed");
		expect(await onCard()).toEqual([null]);
	});

	it("is the one an agent's Stop was allowed for: the next message goes on", async () => {
		const [first, next] = [word(), word()];
		const child = await start("queue-held", first);
		await queue(child, `Then ${next}`);
		const me = await thread("Caller", { status: "running" });
		await set(child, { parentId: me, title: "Child" });
		aroundNextLineHold(pl, async (hold) => {
			release(first);
			await prompted(next);
			return hold();
		});

		const out = await call(me, "pl_thread_stop", { requestId: randomUUID(), threads: [child] });

		expect(out.text).toContain(
			`skipped · ${short(child)} "Child" /threads/${child} · that turn has ended and a newer one runs`,
		);
		expect(await row(child)).toMatchObject({ status: "running", stopRequestedAt: null });
	});
});

describe("A wake that came due as the Stop was pressed", () => {
	it("leaves nothing in the line for Continue to send", async () => {
		const key = word();
		const id = await start("queue-held", key);
		const wake = await later(id, "2098-01-01T00:00:00Z");
		let stopped: number | undefined;
		const sending = beforeNextSend(pl, async () => {
			stopped = (await press(id, await shown(id))).status;
		});

		await runWakePass(pl, new Date("2098-01-02T00:00:00Z"));

		expect(sending).toHaveBeenCalledWith(id, expect.anything(), "queue", [], wake);
		expect(stopped).toBe(200);
		expect(await wakeState(wake)).toBe("held");
		expect((await row(id)).pausedAt).toEqual(expect.any(Date));
		expect(await readWaitingRows(pl, id)).toEqual([]);
		await ends(id, "cancelled");
	});
});
