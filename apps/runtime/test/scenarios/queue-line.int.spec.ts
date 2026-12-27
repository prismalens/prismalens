// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The one stored line per thread, through the running app. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { installFakeAgent, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 40_000 });

const pl = new ScenarioApp({ mcp: true });
const { thread, call } = threadKit(pl);

beforeAll(async () => {
	// Copilot takes no message while it works, so sending one now stops its turn.
	installFakeAgent(join(pl.workspace, "harness-bin"), { binaries: ["copilot"], session: "success", stateDir: pl.fakeState, mcp: true });
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const preview = (on: boolean) => pl.api("/previews/message-queue", { method: "PUT", body: { on } });
beforeEach(async () => {
	await preview(true);
});

/** Words that name one message; releasing one ends the turn that carries it. */
const made: string[] = [];
const word = () => {
	const key = `w-${randomUUID().slice(0, 8)}`;
	made.push(key);
	return key;
};
const release = (...keys: string[]) => {
	for (const key of keys) releaseRun(key, pl.fakeState);
};
// A turn a failed test left held would outlive it.
afterEach(() => release(...made.splice(0)));

/** For each prompt carrying any of `keys`, which of them it carries, in the order the agent got them. */
function sent(...keys: string[]): string[][] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw
		.split("\n")
		.filter(Boolean)
		.map((line) => keys.filter((k) => line.includes(k)))
		.filter((found) => found.length > 0);
}
const gets = (keys: string[], expected: string[][]) =>
	eventually(
		async () => sent(...keys),
		(s) => s.length >= expected.length,
		`the agent to get ${expected.length} messages`,
		20_000,
	).then((s) => expect(s).toEqual(expected));

const quiet = () => new Promise((r) => setTimeout(r, 1_500));
const statusOf = async (id: string) => (await pl.thread(id)).status;
const completes = (id: string) =>
	eventually(() => statusOf(id), (s) => s === "completed", `thread ${id} to complete`, 20_000);

type Line = { paused: { cause: string } | null; messages: { messageId: string; text: string }[] };
const lineOf = (id: string) => pl.api<Line>(`${threadPath(id)}/line`);
const waiting = async (id: string) => (await lineOf(id)).messages.map((m) => m.text);

const say = (id: string, text: string, mode: "queue" | "now" = "queue") =>
	pl.api<{ messageId?: string }>(`${threadPath(id)}/messages`, { method: "POST", body: { text, mode } });
const stop = (id: string) => pl.api(`${threadPath(id)}/cancel`, { method: "POST" });

/** A thread whose first turn is held on `key`. */
async function held(key = word(), harness = "opencode") {
	const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `Look at the pool fake-session:queue-held ${key}`, harness },
	});
	await gets([key], [[key]]);
	return { id, key };
}

/** A thread that finished its first turn. */
async function idle() {
	const t = await held();
	release(t.key);
	await completes(t.id);
	return t.id;
}

/** Another thread's agent, which `to` reads; `access` decides whether it may stop a turn it didn't start. */
async function agent(to: string, access = "full-access") {
	const from = await thread("Agent", { accessLevel: access });
	await (await pl.prisma()).threadMessage.create({
		data: { rootId: from, fromId: to, toId: from, type: "message", text: "hello", mode: "queue", requestId: randomUUID(), state: "delivered" },
	});
	return async (text: string, mode: "queue" | "steer" = "queue") => {
		const answer = await call(from, "pl_thread_send", { to, text, mode, requestId: randomUUID() });
		expect(answer.isError, JSON.stringify(answer.value)).toBe(false);
		return answer.value as { status: string; messageId: string; link: string; note?: string };
	};
}

describe("switching the preview", () => {
	it("on, with a message waiting the old way, sends it and then the new one, each once", async () => {
		await preview(false);
		const t = await held();
		const [old, neu] = [word(), word()];
		release(old, neu);
		await say(t.id, `old ${old}`);
		await preview(true);
		await say(t.id, `new ${neu}`);

		release(t.key);

		await gets([old, neu], [[old], [neu]]);
		await completes(t.id);
		await quiet();
		expect(sent(old, neu)).toEqual([[old], [neu]]);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("off, with stored messages waiting, sends them and then the new one, each once", async () => {
		const t = await held();
		const [a, b, c] = [word(), word(), word()];
		await say(t.id, `first ${a}`);
		await say(t.id, `second ${b}`);
		await preview(false);
		await say(t.id, `third ${c}`);
		release(a, b, c);

		release(t.key);

		await gets([a, b, c], [[a], [b], [c]]);
		await completes(t.id);
		await quiet();
		expect(sent(a, b, c)).toEqual([[a], [b], [c]]);
		expect(await waiting(t.id)).toEqual([]);
	});

	it("off, leaves a stopped thread stopped with no turn until a person presses Continue", async () => {
		const t = await held();
		const [a, b] = [word(), word()];
		await say(t.id, `first ${a}`);
		await stop(t.id);
		await eventually(() => statusOf(t.id), (s) => s === "cancelled", "the stop", 20_000);
		await preview(false);
		const tell = await agent(t.id);
		await tell(`from the agent ${b}`);
		await quiet();

		expect(sent(a, b)).toEqual([]);
		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([`first ${a}`, `from the agent ${b}`]);
		expect(await statusOf(t.id)).toBe("cancelled");

		release(a, b);
		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: {} });

		await gets([a, b], [[a], [b]]);
		await completes(t.id);
		expect((await lineOf(t.id)).paused).toBeNull();
	});
});

describe("switching the preview off after a Stop with nothing waiting", () => {
	it("keeps a thread's message waiting until a person presses Continue", async () => {
		await preview(true);
		const t = await held();
		const b = word();
		await stop(t.id);
		await eventually(() => statusOf(t.id), (s) => s === "cancelled", "the stop", 20_000);
		await preview(false);
		const tell = await agent(t.id);
		release(b);

		await tell(`from the agent ${b}`);
		await quiet();

		expect(sent(b)).toEqual([]);
		expect((await lineOf(t.id)).paused?.cause).toBe("stop");
		expect(await waiting(t.id)).toEqual([`from the agent ${b}`]);
		await pl.api(`/threads/${t.id}/scheduled/resume`, { method: "POST", body: {} });
		await gets([b], [[b]]);
		await completes(t.id);
	});
});

describe("two messages at once to an idle thread", () => {
	it.each([
		{ first: "person", second: "person" },
		{ first: "person", second: "agent" },
		{ first: "agent", second: "agent" },
	])("from $first and $second starts one turn, stores the other and sends both once", async ({ first, second }) => {
		const id = await idle();
		const sender = async (kind: string) => (kind === "person" ? (text: string) => say(id, text) : await agent(id));
		const [one, two] = [await sender(first), await sender(second)];
		const keys = [word(), word()];

		await Promise.all([one(`one ${keys[0]}`), two(`two ${keys[1]}`)]);

		const [running] = (await eventually(async () => sent(...keys), (s) => s.length >= 1, "a turn to start", 20_000))[0] as string[];
		const other = keys.find((k) => k !== running) as string;
		await quiet();
		expect(sent(...keys)).toEqual([[running]]);
		expect((await waiting(id)).map((text) => text.includes(other))).toEqual([true]);

		release(...keys);

		await completes(id);
		await quiet();
		expect(sent(...keys)).toEqual([[running], [other]]);
		expect(await waiting(id)).toEqual([]);
	});
});

// A send inside the closing window may itself wait up to 30 s for the job to close.
describe("a message that arrives as the run ends", { timeout: 90_000 }, () => {
	it.each(["before", "during", "after"] as const)("%s the write that ends it is sent once, by one turn", async (when) => {
		const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
		const threadRuns = pl.resolve<InstanceType<typeof ThreadRunsService>>(ThreadRunsService) as InstanceType<
			typeof ThreadRunsService
		>;
		const id = await idle();
		const [a, b] = [word(), word()];
		await say(id, `first ${a}`);
		await gets([a], [[a]]);
		release(b);

		let arrival: Promise<string> | undefined;
		let leftAt = "";
		// Answered as words, so a refusal never breaks the write it arrived beside.
		const arrive = () => {
			arrival ??= say(id, `arriving ${b}`).then(
				() => "taken",
				(e: Error) => e.message,
			);
			return arrival;
		};
		const { lineGoesOn } = threadRuns;
		const settle = threadRuns.settleFollowUp.bind(threadRuns);
		const spy =
			when === "during"
				? undefined
				: vi.spyOn(threadRuns, "settleFollowUp").mockImplementation(async (...args) => {
						if (args[0] !== id) return settle(...args);
						if (when === "before") await arrive();
						const applied = await settle(...args);
						leftAt ||= await statusOf(id);
						if (when === "after") await arrive();
						return applied;
					});
		// Asked inside the write's own transaction, so the message lands while it is open.
		if (when === "during")
			threadRuns.lineGoesOn = async (tx, thread) => {
				if (thread === id) void arrive();
				return lineGoesOn(tx, thread);
			};
		try {
			release(a);

			await eventually(async () => arrival, (p) => p !== undefined, "the arrival", 40_000);
			expect(await arrival).toBe("taken");
			// There before the write, so the write sees it and never says the thread finished.
			expect(leftAt === "completed").toBe(when === "after");
			await gets([a, b], [[a], [b]]);
			await completes(id);
			await quiet();
			expect(sent(a, b)).toEqual([[a], [b]]);
			expect(await waiting(id)).toEqual([]);
			expect(await statusOf(id)).toBe("completed");
		} finally {
			spy?.mockRestore();
			threadRuns.lineGoesOn = lineGoesOn;
		}
	});
});

describe("a message that no longer goes when the run it waited for ends", { timeout: 90_000 }, () => {
	it.each(["removed", "opened for editing"])("%s right after the run's end is written: the thread completes", async (how) => {
		const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
		const threadRuns = pl.resolve<InstanceType<typeof ThreadRunsService>>(ThreadRunsService) as InstanceType<
			typeof ThreadRunsService
		>;
		const id = await idle();
		const [a, b] = [word(), word()];
		await say(id, `first ${a}`);
		await gets([a], [[a]]);
		const settle = threadRuns.settleFollowUp.bind(threadRuns);
		let left = "";
		const spy = vi.spyOn(threadRuns, "settleFollowUp").mockImplementation(async (...args) => {
			if (args[0] !== id || left) return settle(...args);
			// Stored after the run last looked for a message, so the run ends with this one waiting.
			const { messageId } = await say(id, `second ${b}`);
			const applied = await settle(...args);
			left = await statusOf(id);
			const path = `${threadPath(id)}/messages/${messageId}`;
			if (how === "removed") await pl.api(path, { method: "DELETE" });
			else await pl.api(`${path}/edit`, { method: "POST", body: { replaces: null } });
			return applied;
		});
		try {
			release(a, b);

			await completes(id);

			expect(left).toBe("pending");
			const db = await pl.prisma();
			const { completedAt } = await db.thread.findUniqueOrThrow({ where: { id } });
			const { finishedAt } = await db.job.findUniqueOrThrow({ where: { threadId: id } });
			expect(finishedAt).not.toBeNull();
			expect(completedAt).toEqual(finishedAt);
			expect(sent(b)).toEqual([]);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("a message that no longer goes when the run it waited for ends", { timeout: 90_000 }, () => {
	it.each(["removed", "opened for editing"])("%s right after the run's end is written: the thread completes", async (how) => {
		const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
		const runs = pl.resolve<InstanceType<typeof ThreadRunsService>>(ThreadRunsService) as InstanceType<
			typeof ThreadRunsService
		>;
		const id = await idle();
		const [a, b] = [word(), word()];
		await say(id, `first ${a}`);
		await gets([a], [[a]]);
		const settle = runs.settleFollowUp.bind(runs);
		let left = "";
		const spy = vi.spyOn(runs, "settleFollowUp").mockImplementation(async (...args) => {
			if (args[0] !== id || left) return settle(...args);
			// Stored after the run last looked for a message, so the run ends with this one waiting.
			const { messageId } = await say(id, `second ${b}`);
			const applied = await settle(...args);
			left = await statusOf(id);
			const path = `${threadPath(id)}/messages/${messageId}`;
			if (how === "removed") await pl.api(path, { method: "DELETE" });
			else await pl.api(`${path}/edit`, { method: "POST", body: { replaces: null } });
			return applied;
		});
		try {
			release(a, b);

			await completes(id);

			expect(left).toBe("pending");
			const db = await pl.prisma();
			const { completedAt } = await db.thread.findUniqueOrThrow({ where: { id } });
			const { finishedAt } = await db.job.findUniqueOrThrow({ where: { threadId: id } });
			expect(finishedAt).not.toBeNull();
			expect(completedAt).toEqual(finishedAt);
			expect(sent(b)).toEqual([]);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("while the line still holds something", () => {
	it("no finish is recorded; then it happens once", async () => {
		const starter = await idle();
		await (await pl.prisma()).thread.update({ where: { id: starter }, data: { accessLevel: "full-access" } });
		const [first, next] = [word(), word()];
		const started = await call(starter, "pl_thread_start", {
			title: "Check the pool",
			brief: `Check the pool. fake-session:queue-held ${first}`,
			workspace: { kind: "same_project_fresh" },
			requestId: randomUUID(),
		});
		const child = started.value.id as string;
		await gets([first], [[first]]);
		const prisma = await pl.prisma();
		const finishes = async () =>
			(await pl.api<{ events: { threadId: string; kind: string }[] }>("/attention/events?filter=all&limit=50")).events.filter(
				(e) => e.threadId === child && e.kind === "finished",
			).length;
		await say(child, `more ${next}`);

		const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
		const threadRuns = pl.resolve<InstanceType<typeof ThreadRunsService>>(ThreadRunsService) as InstanceType<
			typeof ThreadRunsService
		>;
		// What each of the runs' own writes left the child at, read before anything else could move it.
		const left: string[] = [];
		const spies = (["writeResultWithRelations", "updateStatusInternal", "settleFollowUp"] as const).map((name) => {
			const write = (threadRuns[name] as (...args: unknown[]) => Promise<unknown>).bind(threadRuns);
			return vi.spyOn(threadRuns, name).mockImplementation((async (...args: unknown[]) => {
				const written = await write(...args);
				if (args[0] === child) left.push((await prisma.thread.findUniqueOrThrow({ where: { id: child } })).status);
				return written;
			}) as never);
		});
		onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));

		release(first);
		await gets([next], [[next]]);
		await quiet();

		expect(await finishes()).toBe(0);
		expect(left.includes("completed")).toBe(false);
		expect(await statusOf(child)).not.toBe("completed");

		release(next);
		await completes(child);
		await eventually(finishes, (n) => n >= 1, "the finish", 20_000);
		await quiet();
		expect(await finishes()).toBe(1);
	});
});

describe("agents that cut in", () => {
	it("don't stop another agent's cut-in turn, and the person's waiting message goes right after it", async () => {
		const t = await held(word(), "copilot");
		const [p, a, b] = [word(), word(), word()];
		const [one, two] = [await agent(t.id), await agent(t.id)];
		await say(t.id, `person ${p}`);
		await one(`cut ${a}`, "steer");
		await gets([p, a, b], [[a]]);

		const answer = await two(`cut too ${b}`, "steer");
		await quiet();

		expect(answer.note).toBe(`${answer.link} runs a turn another agent's \`steer\` started: your message goes after it.`);
		expect(sent(p, a, b)).toEqual([[a]]);
		// The line shows the order they go in, not the second cut-in first.
		expect((await waiting(t.id)).map((text) => [p, b].find((k) => text.includes(k)))).toEqual([p, b]);

		release(a);
		await gets([p, a, b], [[a], [p]]);
		release(p, b);
		await gets([p, a, b], [[a], [p], [b]]);
		await completes(t.id);
	});

	it("go after a person's Send now", async () => {
		const t = await held(word(), "copilot");
		const [p, a, b] = [word(), word(), word()];
		const [one, two] = [await agent(t.id), await agent(t.id)];
		await one(`cut ${a}`, "steer");
		await gets([p, a, b], [[a]]);
		await two(`cut too ${b}`, "steer");
		await say(t.id, `person ${p}`);
		const mine = (await lineOf(t.id)).messages.find((m) => m.text === `person ${p}`)?.messageId;

		await pl.api(`${threadPath(t.id)}/messages/${mine}/now`, { method: "POST", body: {} });

		await gets([p, a, b], [[a], [p]]);
		release(p, b);
		await gets([p, a, b], [[a], [p], [b]]);
		await completes(t.id);
	});
});

describe("what a sending agent is told when its Send now stops nothing", () => {
	it("says the thread is stopped", async () => {
		const t = await held();
		const [a, b] = [word(), word()];
		await say(t.id, `first ${a}`);
		await stop(t.id);
		await eventually(() => statusOf(t.id), (s) => s === "cancelled", "the stop", 20_000);

		const answer = await (await agent(t.id))(`now ${b}`, "steer");
		await quiet();

		expect(answer.note).toBe(`${answer.link} is stopped: your message waits in line until the user presses Continue.`);
		expect(sent(a, b)).toEqual([]);
	});

	async function asked(session: string, harness: string, event: string, accessLevel?: "supervised") {
		const hold = word();
		const { threadId: id } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Ask me fake-session:${session} ${hold}`, harness, accessLevel },
		});
		const found = await eventually(
			async () => (await pl.api<{ events: { kind: string; ask?: { askId: string } }[] }>(`${threadPath(id)}/events?limit=200`)).events,
			(events) => events.some((e) => e.kind === event),
			"the question",
			20_000,
		);
		return { id, askId: found.find((e) => e.kind === event)?.ask?.askId };
	}

	it("says a question asked by the agent's own permission prompt is open, and leaves the turn running", async () => {
		const { id } = await asked("ask", "claude-code", "permission_ask", "supervised");
		expect((await pl.api<{ accessLevel: string }>(threadPath(id))).accessLevel).toBe("supervised");
		const b = word();

		const answer = await (await agent(id))(`now ${b}`, "steer");
		await quiet();

		expect([answer.note, await statusOf(id), sent(b)]).toEqual([
			`${answer.link} waits for an answer from the user: your message goes once that is given.`,
			"running",
			[],
		]);
		await stop(id);
	});

	// pl_ask_user returns at once and the agent works on, so no turn waits for its question.
	it("stops a turn with a pl_ask_user question open, which stays open and whose answer still reaches the agent", async () => {
		const { id, askId } = await asked("ask-user-held", "copilot", "ask_opened");
		const b = word();
		const open = async () =>
			(await pl.api<{ asks: { ask: { askId: string }; ended?: boolean }[] }>("/threads/asks")).asks
				.filter((a) => a.ask.askId === askId && !a.ended)
				.length;
		const said = async () =>
			(await pl.api<{ events: { kind: string; text?: string }[] }>(`${threadPath(id)}/events?limit=200`)).events
				.flatMap((e) => (e.kind === "agent_step" ? [e.text] : []))
				.join("");

		const answer = await (await agent(id))(`now ${b}`, "steer");

		expect(answer.note).toBeUndefined();
		await gets([b], [[b]]);
		await completes(id);
		expect(await open()).toBe(1);

		await pl.api(`${threadPath(id)}/asks/${askId}`, {
			method: "POST",
			body: { answer: { kind: "question", answers: { q1: { options: ["o1"] } } } },
		});

		await eventually(said, (text) => text.includes("→ Roll back"), "the agent to hear the answer", 20_000);
	});

	it("says the thread isn't its to stop, and leaves the turn running", async () => {
		const t = await held();
		const b = word();

		const asked = await (await agent(t.id, "supervised"))(`now ${b}`, "steer");
		expect(asked.status).toBe("pending_approval");
		const db = await pl.prisma();
		const row = await db.pendingAction.findFirstOrThrow({ where: { tool: "pl_thread_send", state: "pending" } });
		await pl.api(`${threadPath(row.callerId)}/asks/${row.askId}`, {
			method: "POST",
			body: { askId: row.askId, answer: { kind: "permission", decision: "approve" } },
		});
		const done = await eventually(
			() => db.pendingAction.findUniqueOrThrow({ where: { id: row.id } }),
			(a) => a.state === "done",
			"the approved message to be sent",
			20_000,
		);
		const answer = JSON.parse(done.result as string) as { link: string; note?: string };
		await quiet();

		expect(answer.note).toBe(
			`${answer.link} wasn't started by you, so its turn isn't stopped: your message waits in line.`,
		);
		expect(sent(b)).toEqual([]);
		expect(await statusOf(t.id)).toBe("running");
	});
});

describe("who sent a waiting message before the others", () => {
	/** The prompt that carried `key`, as the agent read it. */
	function prompted(key: string): string {
		const line = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8")
			.split("\n")
			.find((l) => l.includes(key));
		const { prompt } = JSON.parse(line ?? '{"prompt":[]}') as { prompt: { text?: string }[] };
		return prompt.map((b) => b.text ?? "").join("");
	}
	/** Who the record says sent the message carrying `key` now; null for nobody. */
	async function nowByOf(threadId: string, key: string) {
		const rows = await (await pl.prisma()).threadEvent.findMany({ where: { threadId: threadId } });
		const said = rows
			.map((r) => JSON.parse(r.event) as { kind: string; text?: string; nowBy?: { kind: string; id?: string } })
			.filter((e) => e.kind === "operator_message" && e.text?.includes(key));
		return said.map((e) => (e.nowBy ? [e.nowBy.kind, e.nowBy.id ?? null] : null));
	}
	const dispatch = async () => {
		const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
		return pl.resolve<InstanceType<typeof DispatchService>>(DispatchService) as InstanceType<typeof DispatchService>;
	};

	/** A held thread with a message from the thread "Alpha" waiting on it. */
	async function waitingFromAlpha(harness?: string) {
		const t = await held(word(), harness);
		const key = word();
		release(key);
		const alpha = await thread("Alpha", { accessLevel: "full-access" });
		await (await dispatch()).sendMessage(
			t.id,
			{ text: `check ${key}`, origin: { kind: "thread", id: alpha, name: "Alpha" } },
			"queue",
		);
		const messageId = (await lineOf(t.id)).messages[0]?.messageId as string;
		return { t, key, alpha, messageId };
	}

	it("the person's Send now says the user sent it, and the author stays", async () => {
		const { t, key, messageId } = await waitingFromAlpha("copilot");

		await pl.api(`${threadPath(t.id)}/messages/${messageId}/now`, { method: "POST", body: {} });
		await gets([key], [[key]]);

		expect(prompted(key)).toBe(`[From Alpha, another thread, not the user. The user sent it now]\ncheck ${key}`);
		// The record is written after the agent has the prompt.
		await eventually(() => nowByOf(t.id, key), (said) => said.length > 0, "the message in the record", 10_000);
		expect(await nowByOf(t.id, key)).toEqual([["person", null]]);
	});

	it("another thread can't send it now: it goes in its turn", async () => {
		const { t, key, messageId } = await waitingFromAlpha();
		const beta = await thread("Beta", { accessLevel: "full-access" });

		const took = await (await dispatch()).sendNow(t.id, messageId, { kind: "thread", id: beta, name: "Beta" });
		release(t.key);
		await gets([key], [[key]]);

		expect(took).toBe(false);
		expect(prompted(key)).toBe(`[From Alpha, another thread, not the user]\ncheck ${key}`);
		expect(await nowByOf(t.id, key)).toEqual([null]);
	});

	it("its own sender's Send now says so and names nobody else", async () => {
		const { t, key, alpha, messageId } = await waitingFromAlpha("copilot");

		await (await dispatch()).sendNow(t.id, messageId, { kind: "thread", id: alpha, name: "Alpha" });
		await gets([key], [[key]]);

		expect(prompted(key)).toBe(`[From Alpha, another thread, not the user. It was sent now, ahead of others]\ncheck ${key}`);
		// The record is written after the agent has the prompt.
		await eventually(() => nowByOf(t.id, key), (said) => said.length > 0, "the message in the record", 10_000);
		expect(await nowByOf(t.id, key)).toEqual([["thread", alpha]]);
	});

	it("a message sent in its turn says nothing about sending now", async () => {
		const { t, key } = await waitingFromAlpha();

		release(t.key);
		await gets([key], [[key]]);

		expect(prompted(key)).toBe(`[From Alpha, another thread, not the user]\ncheck ${key}`);
		expect(await nowByOf(t.id, key)).toEqual([null]);
	});

	it.each([
		["sent in its turn", false],
		["sent now", true],
	])("a person's own message goes out as written when %s", async (_name, now) => {
		const t = await held(word(), now ? "copilot" : "opencode");
		const key = word();
		release(key);
		const { messageId } = await say(t.id, `mine ${key}`);
		const send = now
			? () => pl.api(`${threadPath(t.id)}/messages/${messageId}/now`, { method: "POST", body: {} })
			: async () => release(t.key);

		await send();
		await gets([key], [[key]]);

		expect(prompted(key)).toBe(`mine ${key}`);
	});

	it("a waiting row is labelled for a schedule, a pull request and a wake, and shows others' own words", async () => {
		const t = await held();
		const k = word();
		const from = [
			{ text: `run the sweep ${k}`, origin: { kind: "schedule" as const, id: "c1", name: "nightly" } },
			{ text: `two checks fail ${k}`, origin: { kind: "pr" as const, name: "acme/api#7" } },
			{ text: `Look at the deploy ${k}\nand report`, origin: { kind: "wake" as const, id: "w1" } },
			{ text: `from a person ${k}`, origin: { kind: "person" as const } },
			{ text: `from a thread ${k}`, origin: { kind: "thread" as const, id: "t-9", name: "Helper" } },
		];
		const d = await dispatch();
		for (const said of from) await d.sendMessage(t.id, said, "queue");

		const { messages } = await pl.api<{ messages: { label: string | null; text: string }[] }>(`${threadPath(t.id)}/line`);

		expect(messages.map((m) => [m.label, m.text])).toEqual([
			["scheduled message", `run the sweep ${k}`],
			["new activity", `two checks fail ${k}`],
			[`Look at the deploy ${k}`, `Look at the deploy ${k}\nand report`],
			[null, `from a person ${k}`],
			[null, `from a thread ${k}`],
		]);
		await stop(t.id);
	});
});
