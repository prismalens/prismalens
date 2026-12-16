// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PrismaJobStore } from "../../src/infrastructure/dispatch/job-store.js";
import { liveChanges } from "../../src/core/live/live-changes.js";
import { eventually, type Investigation, ScenarioApp } from "./support/scenario-app.js";
import type { DispatchService } from "../../src/infrastructure/dispatch/dispatch.service.js";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import { systemWritten } from "@prismalens/contracts";
import { parseReset } from "@prismalens/engine";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startFakeAlertmanager } from "../../../../scripts/fakes/fake-alertmanager.mjs";
import {
	fakeEffects,
	fakeForks,
	releaseRun,
	setFakeAgentVersion,
	setFakeCapability,
} from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	LIMIT_RESET_NOTE,
	PROVIDER_BACK_NOTE,
	UNBLOCKED_NOTE,
} from "../../src/modules/wakes/session.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 21_000 }); // slowest test 6760 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

type Session = {
	limit?: {
		mode?: string;
		window?: string;
		resetsAt?: string | null;
		nextAttemptAt?: string;
		attempts?: number;
		maxAttempts?: number;
		autoResume?: boolean;
		gaveUp?: boolean;
		message?: string;
		since?: string;
	};
};

type Event = { kind: string; [k: string]: unknown };

async function startThread(sessionName: string, text = "Please inspect books"): Promise<string> {
	const res = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "none" },
			text: `${text} fake-session:${sessionName}`,
		},
	});
	return res.investigationId;
}

async function waitForStop(id: string, timeoutMs = 30_000): Promise<Investigation> {
	return pl.stopRecorded(id, timeoutMs);
}

async function events(id: string): Promise<Event[]> {
	return (await pl.api<{ events: Event[] }>(`${threadPath(id)}/events?limit=200`)).events;
}

async function session(id: string): Promise<Session> {
	return (await pl.api<{ session: Session }>(`${threadPath(id)}`)).session;
}

function assertPartialTranscript(evs: Event[], toolId: string): void {
	const stepIdx = evs.findIndex(
		(e) =>
			e.kind === "agent_step" &&
			typeof e.text === "string" &&
			e.text.includes("Checking the recent deploys first."),
	);
	expect(stepIdx).toBeGreaterThanOrEqual(0);
	const toolIdx = evs.findIndex(
		(e) =>
			e.kind === "tool_result" &&
			(e.result as { toolCallId?: string })?.toolCallId === toolId,
	);
	expect(toolIdx).toBeGreaterThanOrEqual(0);
	const stopIdx = evs.findIndex((e) =>
		["provider_blocked", "usage_limit", "provider_retry"].includes(e.kind),
	);
	expect(stopIdx).toBeGreaterThanOrEqual(0);
	expect(stepIdx).toBeLessThan(stopIdx);
	expect(toolIdx).toBeLessThan(stopIdx);
}

const EXIT_WARNING =
	"Your last command may or may not have completed: confirm a state-changing command did not take effect before repeating it.";

/** Every prompt the fake agents received whose text contains `marker`, in order. */
function promptsWith(marker: string): string[] {
	let raw = "";
	try {
		raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
	} catch {
		return [];
	}
	return raw
		.split("\n")
		.filter(Boolean)
		.map((l) => (JSON.parse(l) as { prompt: { text?: string }[] }).prompt.map((b) => b.text ?? "").join(""))
		.filter((t) => t.includes(marker));
}

async function row(id: string) {
	return (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
}

describe("An agent that exits mid-turn (#1334 L3-05)", () => {
	it("Given an agent that exits after its provider rejected the key, Then the run fails on that cause and is not continued as an agent exit", async () => {
		const marker = `Key rejected then exit ${Date.now()}`;
		const id = await startThread("failure", marker);

		const failed = await eventually(
			() => row(id),
			(r) => r.status === "failed" && r.liveTurn === null,
			"the run to fail",
			20_000,
		);
		// Give a wrongly started continuation the time it would take to open.
		await new Promise((r) => setTimeout(r, 1_500));

		expect(await row(id)).toMatchObject({ status: "failed", cutTurnId: null, cutCause: null });
		expect(failed.error).toMatch(/^harness exited early \(code=1.*invalid x-api-key/);
		expect((await events(id)).filter((e) => e.kind === "run_interrupted")).toEqual([]);
		expect(promptsWith(marker)).toHaveLength(1);
		expect(promptsWith(EXIT_WARNING).filter((t) => t.includes(marker))).toEqual([]);
	}, 31_000); // 10241 ms on ubuntu CI; 3x, rounded up to the second (#1154)

	it("Given an agent that exits because it is not signed in, Then the run fails on its own words and is not continued as an agent exit", async () => {
		const marker = `Not signed in then exit ${Date.now()}`;
		const id = await startThread("not-signed-in", marker);

		const failed = await eventually(
			() => row(id),
			(r) => r.status === "failed" && r.liveTurn === null,
			"the run to fail",
			20_000,
		);
		// Give a wrongly started continuation the time it would take to open.
		await new Promise((r) => setTimeout(r, 1_500));

		expect(await row(id)).toMatchObject({ status: "failed", cutTurnId: null, cutCause: null });
		expect(failed.error).toBe("harness exited early (code=1 signal=null): Not logged in. Run claude /login");
		expect((await events(id)).filter((e) => e.kind === "run_interrupted")).toEqual([]);
		expect(promptsWith(marker)).toHaveLength(1);
	}, 31_000);

	it("Given an agent that wrote a counted file and exited, When PrismaLens continues the turn once with the warning, Then the write happened once and the turn ends answered", async () => {
		const id = await startThread("exit-after-effect", "Write the exit probe");

		const done = await eventually(
			() => row(id),
			(r) => r.status === "completed" && r.liveTurn === null,
			"the continued turn to end",
			20_000,
		);

		expect(done).toMatchObject({ cutTurnId: null, cutCause: null, lastTurnOutcome: "answered" });
		expect(fakeEffects(pl.fakeState).filter((e) => e.toolCallId === "toolu_exit_write")).toHaveLength(1);
		const marks = (await events(id)).filter((e) => e.kind === "run_interrupted");
		expect(marks.map((e) => e.reason)).toEqual(["agent_exit"]);
		const continued = promptsWith(EXIT_WARNING);
		expect(continued).toHaveLength(1);
		expect(continued[0]).toContain("Your agent process exited at ");
		expect(
			(await events(id)).some(
				(e) => e.kind === "agent_step" && String(e.text).includes("The probe file is already written"),
			),
		).toBe(true);
	});

	it("Given an agent that exits while opening its session, before any prompt, When PrismaLens retries the turn in place, Then the prompt is sent once, with no warning", async () => {
		setFakeCapability("exitOnOpen", true, pl.fakeState);
		const marker = `Retry in place ${Date.now()}`;
		const id = await startThread("success", marker);

		const done = await eventually(
			() => row(id),
			(r) => r.status === "completed",
			"the retried turn to end",
			20_000,
		);

		expect(done).toMatchObject({ cutTurnId: null, cutCause: null });
		expect(promptsWith(marker)).toHaveLength(1);
		expect(promptsWith(marker)[0]).not.toContain(EXIT_WARNING);
		expect((await events(id)).filter((e) => e.kind === "run_interrupted")).toEqual([]);
		// The same turn, counted once: a continuation would carry a new id and `from`.
		const job = await (await pl.prisma()).job.findUniqueOrThrow({ where: { investigationId: id } });
		expect((JSON.parse(job.payload) as { turn: unknown }).turn).toEqual({
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			retries: 1,
		});
	});

	it("Given an agent that exits every time it opens a session, When the in-place retries run out, Then the turn is left cut with no prompt and no warning sent", async () => {
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		const marker = `Never opens ${Date.now()}`;
		try {
			const id = await startThread("success", marker);

			const cut = await eventually(
				() => row(id),
				(r) => r.status === "failed" && !!r.error?.startsWith("Not resumed: "),
				"the turn to be left cut",
				30_000,
			);
			// Give a wrongly started continuation the time it would take to open.
			await new Promise((r) => setTimeout(r, 1_500));

			expect(cut.cutTurnId).toMatch(/^[0-9a-f-]{36}$/);
			expect(await row(id)).toMatchObject({
				status: "failed",
				cutCause: "agent_exit",
				cutTurnId: cut.cutTurnId,
				error: "Not resumed: OpenCode exited while opening its session 4 times, so PrismaLens stopped trying.",
			});
			expect(promptsWith(marker)).toEqual([]);
			expect(promptsWith(EXIT_WARNING).filter((t) => t.includes(marker))).toEqual([]);
			expect((await events(id)).filter((e) => e.kind === "run_interrupted")).toEqual([]);
		} finally {
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		}
	}, 40_000);

	it("Given an agent that exits every time, When it has been continued 3 times, Then PrismaLens stops trying and leaves the turn cut, its thread Interrupted by the exit", async () => {
		const id = await startThread("exit-always", "Keep starting");

		const cut = await eventually(
			() => row(id),
			(r) => r.status !== "pending" && r.status !== "running" && !!r.error?.startsWith("Not resumed: "),
			"the turn to be left cut",
			30_000,
		);

		expect(cut).toMatchObject({
			status: "failed",
			endReason: "interrupted",
			cutCause: "agent_exit",
			error:
				"Not resumed: OpenCode exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
		});
		expect(cut.cutTurnId).toMatch(/^[0-9a-f-]{36}$/);
		const { statuses } = await pl.api<{ statuses: Record<string, unknown> }>("/threads/statuses", {
			method: "POST",
			body: { ids: [id] },
		});
		expect(statuses[id]).toEqual({ status: "interrupted", turnId: cut.cutTurnId, cause: "agent_exit" });
		expect((await events(id)).filter((e) => e.kind === "run_interrupted").map((e) => e.reason)).toEqual([
			"agent_exit",
			"agent_exit",
			"agent_exit",
		]);
		expect(promptsWith("Keep starting").filter((t) => t.includes(EXIT_WARNING))).toHaveLength(3);

		// Resume after the cap authorizes one continuation: the next exit is not continued again.
		await pl.api(`${threadPath(id)}/resume`, { method: "POST", body: { turnId: cut.cutTurnId } });
		const again = await eventually(
			() => row(id),
			(r) =>
				r.status !== "pending" &&
				r.status !== "running" &&
				!!r.cutTurnId &&
				!!r.error?.startsWith("Not resumed: "),
			"the resumed turn to be left cut again",
			30_000,
		);
		await new Promise((r) => setTimeout(r, 1_500));
		expect(again.error).toBe(
			"Not resumed: OpenCode exited during each of the last 3 continuations of this turn, so PrismaLens stopped trying.",
		);
		expect(promptsWith("Keep starting").filter((t) => t.includes(EXIT_WARNING))).toHaveLength(4);
		// The Resume the operator is offered now is the continuation's own turn, cut by its exit.
		const after = await pl.api<{ statuses: Record<string, { turnId?: string }> }>("/threads/statuses", {
			method: "POST",
			body: { ids: [id] },
		});
		expect(after.statuses[id]).toEqual({ status: "interrupted", turnId: again.cutTurnId, cause: "agent_exit" });
		expect(again.cutTurnId).toMatch(/^[0-9a-f-]{36}$/);
		expect(again.cutTurnId).not.toBe(cut.cutTurnId);
	});
});

describe("L3-03: provider-refused turn resume or skip (#1334)", () => {
	const SKIP_NOTE =
		"Your previous request failed at the model provider and was set aside; it is not part of this conversation. Reply in one line that you are ready.";

	const SKIP_REPORT_NOTE =
		"Your previous request failed at the model provider and was set aside; it is not part of this conversation. Continue the investigation from your last step.";
	const NOTHING_BEFORE = "Nothing came before this message to carry on with. Resume sends it again.";
	const ALREADY_RESUMING = "This turn is already resuming.";

	function sessionPrompts(sessionId: string): string[] {
		let raw = "";
		try {
			raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
		} catch {
			return [];
		}
		return raw
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { sessionId: string; prompt: { text?: string }[] })
			.filter((p) => p.sessionId === sessionId)
			.map((p) => p.prompt.map((b) => b.text ?? "").join(""));
	}

	function sessionHistory(sessionId: string): string[] {
		let raw = "";
		try {
			raw = readFileSync(join(pl.fakeState, "history.jsonl"), "utf8");
		} catch {
			return [];
		}
		return raw
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { sessionId: string; text: string })
			.filter((h) => h.sessionId === sessionId)
			.map((h) => h.text);
	}

	async function startPoisonThread(mark: string) {
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: {
				subject: { kind: "none" },
				text: `Remember ${mark} fake-session:provider-poison`,
			},
		});
		return eventually(
			() => row(id),
			(r) => r.status === "completed" && r.liveTurn === null,
			"turn 1 to complete",
			20_000,
		);
	}

	it("provider refusal cuts with cause provider; normal Resume resends PL-POISON once in same session and concurrent Resume returns 200 and 409", async () => {
		const mark = `PL-MARK-norm${Date.now()}`;
		const poison = `PL-POISON-norm-${Date.now()}`;
		const initial = await startPoisonThread(mark);

		await pl.api(`${threadPath(initial.id)}/messages`, {
			method: "POST",
			body: { text: poison },
		});
		const cut = await eventually(
			() => row(initial.id),
			(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== null,
			"provider-refused turn to settle",
			20_000,
		);

		expect(cut.cutCause).toBe("provider");
		expect(cut.endReason).toBe("interrupted");
		expect(cut.cutTurnId).toMatch(/^[0-9a-f-]{36}$/);
		expect((await events(initial.id)).at(-1)).toMatchObject({
			kind: "run_interrupted",
			reason: "provider",
			turnId: cut.cutTurnId,
		});
		expect(promptsWith(poison)).toHaveLength(1);

		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<DispatchService>(DispatchService)!;
		const admit = dispatch.withAdmission.bind(dispatch);
		let release!: () => void;
		const start = new Promise<void>((resolve) => { release = resolve; });
		let arrivals = 0;
		const admission = vi.spyOn(dispatch, "withAdmission").mockImplementation(async (id, work) => {
			if (id === initial.id) {
				arrivals++;
				if (arrivals === 1) await vi.waitUntil(() => arrivals >= 2, { timeout: 10_000 });
				else if (arrivals === 2) await vi.waitUntil(() => arrivals >= 3, { timeout: 10_000 });
				else if (arrivals === 3) await start;
			}
			return admit(id, work);
		});
		try {
			const resume = () => pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId: cut.cutTurnId });
			const requests = Promise.all([resume(), resume()]);
			await vi.waitUntil(() => arrivals === 3, { timeout: 10_000 });
			const [one, two] = await requests;
			const [won, lost] = one.status === 200 ? [one, two] : [two, one];
			expect(won.status).toBe(200);
			expect(lost.status).toBe(409);
			expect(await lost.json()).toMatchObject({ message: ALREADY_RESUMING });
		} finally {
			release();
			admission.mockRestore();
		}

		const again = await eventually(
			() => row(initial.id),
			(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== cut.cutTurnId,
			"retried poison turn to settle",
			20_000,
		);
		expect(again.cutCause).toBe("provider");
		expect(again.acpSessionId).toBe(initial.acpSessionId);
		expect(promptsWith(poison)).toHaveLength(2);
	}, 30_000);

	it("skip: true on a non-provider cut returns 409 with the exact refusal message", async () => {
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		try {
			const id = await startThread("success", `NonProviderSkip ${Date.now()}`);
			const cut = await eventually(
				() => row(id),
				(r) => r.status === "failed" && !!r.cutTurnId,
				"non-provider cut to be recorded",
				25_000,
			);
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
			const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, {
				turnId: cut.cutTurnId,
				skip: true,
			});
			expect(res.status).toBe(409);
			expect(await res.json()).toMatchObject({
				message: "Only a turn the provider refused can be resumed without it.",
			});
		} finally {
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		}
	}, 35_000);

	it("skip: true on fresh handoff excludes PL-POISON from seed and prompts, preserves turn-1 recall, and leaves no duplicate transcript rows", async () => {
		const mark = `PL-MARK-skip${Date.now()}`;
		const poison = `PL-POISON-skip-${Date.now()}`;
		const initial = await startPoisonThread(mark);

		await pl.api(`${threadPath(initial.id)}/messages`, {
			method: "POST",
			body: { text: poison },
		});
		const cut = await eventually(
			() => row(initial.id),
			(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== null,
			"provider-refused turn to settle",
			20_000,
		);
		expect(cut.cutCause).toBe("provider");

		const skipRes = await pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, {
			turnId: cut.cutTurnId,
			skip: true,
		});
		expect(skipRes.status).toBe(200);

		const skipped = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null,
			"skip resume to complete",
			20_000,
		);
		expect(promptsWith(poison)).toHaveLength(1);
		const freshPrompts = sessionPrompts(skipped.acpSessionId ?? "");
		expect(freshPrompts.some((p) => p.includes(SKIP_NOTE))).toBe(true);
		expect(freshPrompts.some((p) => p.includes(poison))).toBe(false);

		await pl.api(`${threadPath(initial.id)}/messages`, {
			method: "POST",
			body: { text: "PL-RECALL check" },
		});
		await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null,
			"recall follow-up to complete",
			20_000,
		);

		const allEvents = await events(initial.id);
		expect(
			allEvents.some((e) => e.kind === "agent_step" && String(e.text).includes(`recall:${mark}`)),
		).toBe(true);
		const keys = allEvents.map((e) => `${String(e.branchId)}:${String(e.seq)}`);
		expect(new Set(keys).size).toBe(keys.length);
		expect(
			allEvents.filter((e) => e.kind === "operator_message" && String(e.text).includes(mark)),
		).toHaveLength(1);
		expect(
			allEvents.filter((e) => e.kind === "operator_message" && String(e.text).includes("PL-RECALL")),
		).toHaveLength(1);
		expect(allEvents.filter((e) => e.kind === "operator_message" && e.text === SKIP_NOTE)).toHaveLength(1);
		expect(
			allEvents.filter((e) => e.kind === "operator_message" && String(e.text).includes(poison)),
		).toHaveLength(1);
	}, 35_000);

	it("skip: true when fork is offered forks at last good message without PL-POISON", async () => {
		setFakeCapability("fork", true, pl.fakeState);
		// Only Claude has a verified fork-at-message fact; the default harness never forks.
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
		setFakeAgentVersion("0.109.0", pl.fakeState);
		try {
			const mark = `PL-MARK-fork${Date.now()}`;
			const poison = `PL-POISON-fork-${Date.now()}`;
			const forksBefore = fakeForks(pl.fakeState).length;
			const initial = await startPoisonThread(mark);

			await pl.api(`${threadPath(initial.id)}/messages`, {
				method: "POST",
				body: { text: poison },
			});
			const cut = await eventually(
				() => row(initial.id),
				(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== null,
				"provider-refused turn to settle",
				20_000,
			);
			expect(cut.cutCause).toBe("provider");

			const skipRes = await pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, {
				turnId: cut.cutTurnId,
				skip: true,
			});
			expect(skipRes.status).toBe(200);

			const forked = await eventually(
				() => row(initial.id),
				(r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null,
				"fork skip resume to complete",
				20_000,
			);
			const forksSince = fakeForks(pl.fakeState).slice(forksBefore);
			expect(forksSince).toHaveLength(1);
			expect(forksSince[0]?.ignored).toBe(false);
			expect(forked.acpSessionId).toBe(forksSince[0]?.to);

			const hist = sessionHistory(forked.acpSessionId ?? "");
			expect(hist.some((t) => t.includes(mark))).toBe(true);
			expect(hist.some((t) => t.includes(poison))).toBe(false);
			expect(sessionPrompts(forked.acpSessionId ?? "").some((p) => p.includes(SKIP_NOTE))).toBe(true);
			expect(promptsWith(poison)).toHaveLength(1);
		} finally {
			setFakeCapability("fork", false, pl.fakeState);
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
			setFakeAgentVersion(null, pl.fakeState);
		}
	}, 35_000);
	const settled = (r: { status: string; liveTurn: unknown; cutTurnId: string | null }, not: string | null = null) =>
		!["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== null && r.cutTurnId !== not;

	type Message = { kind: string; text?: string; delivered?: boolean; seq: number; via?: { restart?: { cause?: string } } };
	const said = (evs: Event[]) => evs as unknown as Message[];

	/**
	 * A thread whose first turn is held while B is queued and C is sent Now: the engine cancels the turn
	 * and sends B and C as one prompt, the second of the job, and the provider refuses it.
	 */
	async function refusedBatch(tag: string) {
		const mark = `PL-MARK-${tag}${Date.now()}`;
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const queued = `PL-B-queued-${tag}-${Date.now()}`;
		const now = `PL-POISON-C-now-${tag}-${Date.now()}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember ${mark} fake-session:provider-poison-held ${hold}` },
		});
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: queued, mode: "queue" } });
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: now, mode: "now" } });
		const cut = await eventually(() => row(id), (r) => settled(r), "the batched prompt to be refused", 25_000);
		// A later prompt of the saved session is not held again.
		releaseRun(hold, pl.fakeState);
		return { id, mark, queued, now, cut };
	}

	it("Resume of a refused first message sends the job's own message again exactly as first sent, as a new turn, with no provider note", async () => {
		const poison = `PL-POISON-first-${Date.now()}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `${poison} fake-session:provider-poison` },
		});
		const cut = await eventually(() => row(id), (r) => settled(r), "the first message to be refused", 25_000);
		expect(cut.cutCause).toBe("provider");
		expect(cut.acpSessionId).toEqual(expect.any(String));

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		// The thread namer's own prompt quotes the message too; it is not the agent's turn.
		const agentPrompts = () => promptsWith(poison).filter((p) => !p.startsWith("You name threads."));
		const resent = await eventually(async () => agentPrompts(), (p) => p.length === 2, "the message to go again", 25_000);

		expect(resent).toHaveLength(2);
		expect(resent[1]).toBe(resent[0]);
		expect(resent[1]).not.toContain("Your model provider");
		expect(resent[1]).not.toContain("PrismaLens is sending it again");
		expect(
			said(await events(id)).filter((e) => e.kind === "operator_message" && e.via?.restart?.cause === "provider"),
		).toEqual([]);
		const again = await eventually(() => row(id), (r) => settled(r, cut.cutTurnId), "the rerun's refusal to settle", 25_000);
		expect(again.cutTurnId).toEqual(expect.any(String));
		expect(again.cutTurnId).not.toBe(cut.cutTurnId);
	}, 35_000);

	it("Resume of a refused later prompt that carried queued B and Now C sends B and C joined by a blank line again, verbatim, in the same session, not the job's first message", async () => {
		const { id, mark, queued, now, cut } = await refusedBatch("resume");
		expect(cut.cutCause).toBe("provider");
		expect(promptsWith(`${queued}\n\n${now}`)).toHaveLength(1);

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		const again = await eventually(() => row(id), (r) => settled(r, cut.cutTurnId), "the resent prompt to settle", 25_000);

		expect(again.acpSessionId).toBe(cut.acpSessionId);
		const resent = promptsWith(`${queued}\n\n${now}`);
		expect(resent).toHaveLength(2);
		expect(resent[1]).toBe(resent[0]);
		expect(resent[1]).not.toContain("refused");
		expect(promptsWith(mark).filter((p) => !p.startsWith("You name threads."))).toHaveLength(1);
	}, 45_000);

	it("skip: true on a refused prompt that carried queued B and Now C sets aside from B, through the last event before the skip, and records one turn_set_aside with the cut turn", async () => {
		const { id, queued, now, cut } = await refusedBatch("skip");
		const before = said(await events(id));
		const b = before.find((e) => e.kind === "operator_message" && e.delivered === true && e.text === queued);
		const c = before.find((e) => e.kind === "operator_message" && e.delivered === true && e.text === now);
		if (!b || !c) throw new Error("B and C were not both delivered");
		expect(b.seq).toBeLessThan(c.seq);

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId, skip: true });
		expect(res.status).toBe(200);
		const skipped = await eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);

		// The prompt after the skip leaves out B as well as C: the set-aside range starts at B.
		const nextPrompts = sessionPrompts(skipped.acpSessionId ?? "");
		expect(nextPrompts.length).toBeGreaterThan(0);
		expect(nextPrompts.filter((p) => p.includes(queued))).toEqual([]);
		expect(nextPrompts.filter((p) => p.includes(now))).toEqual([]);
		expect(nextPrompts.some((p) => p.includes(SKIP_NOTE))).toBe(true);

		const after = await events(id);
		const asides = after.filter((e) => e.kind === "turn_set_aside");
		expect(asides).toHaveLength(1);
		expect(asides[0]).toMatchObject({
			kind: "turn_set_aside",
			fromSeq: b.seq,
			throughSeq: before.at(-1)?.seq,
			turnId: cut.cutTurnId,
		});
	}, 45_000);

	/** A thread on a project of its own, so its first prompt goes out from a repository worktree. */
	async function startOnProject(name: string, text: string): Promise<string> {
		const project = await pl.api<{ id: string }>("/repositories/source", {
			method: "POST",
			body: { source: pl.localRepo(name) },
		});
		const { investigationId } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "project", repositoryId: project.id }, text, accessLevel: "supervised" },
		});
		return investigationId;
	}

	it("skip: true on a project thread whose first prompt was refused returns 409 with the exact message, and sets nothing aside", async () => {
		const id = await startOnProject("books", "BooksListSlow fake-session:provider-refuse-first");
		const cut = await eventually(() => row(id), (r) => settled(r), "the first prompt to be refused", 30_000);
		expect(cut.cutCause).toBe("provider");
		const before = said(await events(id));

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId, skip: true });

		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ message: NOTHING_BEFORE });
		const after = await events(id);
		expect(after.filter((e) => e.kind === "turn_set_aside")).toEqual([]);
		expect(after.at(-1)?.seq).toBe(before.at(-1)?.seq);
		expect(await row(id)).toMatchObject({ cutTurnId: cut.cutTurnId, cutCause: "provider" });
	}, 60_000);

	it("Resume of a refused report-repair prompt sends the agent the exact repair text again, unwrapped, with no provider note", async () => {
		const brief = "BooksListSlow fake-session:provider-repair-refused";
		const id = await pl.scheduledRun("Repair", brief, { report: true });
		const cut = await eventually(() => row(id), (r) => settled(r), "the repair prompt to be refused", 30_000);
		expect(cut.cutCause).toBe("provider");
		expect(cut.acpSessionId).toEqual(expect.any(String));

		const [repair] = promptsWith("Your final message did not carry a valid report");
		expect(repair).toContain("Reply with ONLY one fenced");
		expect(said(await events(id)).filter((e) => e.kind === "operator_message" && e.delivered === true).map((e) => e.text)).toEqual([brief]);

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBeLessThan(300);
		await eventually(
			async () => promptsWith("Your final message did not carry a valid report"),
			(p) => p.length === 2,
			"the repair prompt to go again",
			30_000,
		);

		const sent = promptsWith("Your final message did not carry a valid report");
		expect(sent[1]).toBe(repair);
		expect(sent[1]).not.toContain("The message it refused was");
		expect(sent[1]).not.toContain("Your model provider refused");
		expect(promptsWith("The message it refused was")).toEqual([]);
		expect(promptsWith("Continue the investigation from your last step.")).toEqual([]);
	}, 90_000);

	it("a Start fresh with a summary after a skip seeds the new session without the refused message, and the refused text went out once", async () => {
		const mark = `PL-MARK-fresh${Date.now()}`;
		const poison = `PL-POISON-fresh-${Date.now()}`;
		const initial = await startPoisonThread(mark);
		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: poison } });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the refused turn to settle", 20_000);
		await pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId: cut.cutTurnId, skip: true });
		const skipped = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null,
			"the skip to complete",
			20_000,
		);

		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: "PL-RECALL fresh start", fresh: true } });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== skipped.acpSessionId,
			"the fresh session to answer",
			25_000,
		);

		const seeded = sessionPrompts(fresh.acpSessionId ?? "");
		expect(seeded.some((p) => p.includes(mark))).toBe(true);
		expect(seeded.some((p) => p.includes(poison))).toBe(false);
		expect(promptsWith(poison)).toHaveLength(1);
	}, 60_000);

	it("skip: true refused because the thread's agent is switched Off leaves no turn_set_aside, so a Start fresh with a summary still carries the refused text", async () => {
		const mark = `PL-MARK-failskip${Date.now()}`;
		const poison = `PL-POISON-failskip-${Date.now()}`;
		const initial = await startPoisonThread(mark);
		const agent = initial.harness as string;
		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: poison } });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the refused turn to settle", 20_000);
		expect(cut.cutCause).toBe("provider");
		const lastSeq = (await events(initial.id)).at(-1)?.seq;

		await pl.api("/settings/harness", { method: "PATCH", body: { off: { [agent]: true } } });
		try {
			const res = await pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId: cut.cutTurnId, skip: true });
			expect(res.status).toBe(409);
			const row = HARNESS_REGISTRY[agent as HarnessId];
			expect(await res.json()).toMatchObject({
				message: `${row.label} is off. Turn it on in Settings → Agents. Install it (${row.install}), or pick another agent.`,
			});
		} finally {
			await pl.api("/settings/harness", { method: "PATCH", body: { off: { [agent]: false } } });
		}

		const after = await events(initial.id);
		expect(after.filter((e) => e.kind === "turn_set_aside")).toEqual([]);
		expect(after.at(-1)?.seq).toBe(lastSeq);
		expect(await row(initial.id)).toMatchObject({ cutTurnId: cut.cutTurnId, cutCause: "provider", liveTurn: null });

		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: "PL-RECALL after failed skip", fresh: true } });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== cut.acpSessionId,
			"the fresh session to answer",
			25_000,
		);
		expect(sessionPrompts(fresh.acpSessionId ?? "").some((p) => p.includes(poison))).toBe(true);
	}, 60_000);

	it("skip: true whose job enqueue throws after the marker insert and whose process dies before any cleanup leaves no turn_set_aside, the thread still cut, and a Start fresh with a summary still carries the refused text", async () => {
		const mark = `PL-MARK-enqfail${Date.now()}`;
		const poison = `PL-POISON-enqfail-${Date.now()}`;
		const initial = await startPoisonThread(mark);
		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: poison } });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the refused turn to settle", 20_000);
		expect(cut.cutCause).toBe("provider");
		const lastSeq = (await events(initial.id)).at(-1)?.seq;

		// The enqueue is the last step of the admission, after the marker insert; no compensating delete can run.
		const enqueue = vi.spyOn(PrismaJobStore.prototype, "enqueue").mockRejectedValueOnce(new Error("job enqueue failed"));
		const prisma = await pl.prisma();
		const cleanup = vi.spyOn(prisma.investigationEvent, "deleteMany").mockRejectedValue(new Error("process died before cleanup"));
		try {
			const res = await pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, { turnId: cut.cutTurnId, skip: true });
			expect(res.status).toBeGreaterThanOrEqual(400);
			expect(enqueue).toHaveBeenCalledTimes(1);
		} finally {
			cleanup.mockRestore();
			enqueue.mockRestore();
		}

		const after = await events(initial.id);
		expect(after.filter((e) => e.kind === "turn_set_aside")).toEqual([]);
		expect(after.at(-1)?.seq).toBe(lastSeq);
		expect(await row(initial.id)).toMatchObject({ cutTurnId: cut.cutTurnId, cutCause: "provider", liveTurn: null });

		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: "PL-RECALL after enqueue failure", fresh: true } });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== cut.acpSessionId,
			"the fresh session to answer",
			25_000,
		);
		expect(sessionPrompts(fresh.acpSessionId ?? "").some((p) => p.includes(poison))).toBe(true);
	}, 60_000);

	it("a skip interrupted by a PrismaLens restart is recovered without the refused message and in a fresh handoff session, not the one that held it", async () => {
		const mark = `PL-MARK-recover${Date.now()}`;
		const poison = `PL-POISON-recover-${Date.now()}`;
		const hold = "Reply in one line that you are ready";
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember ${mark} fake-session:provider-skip-held` },
		});
		await eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null, "turn 1 to complete", 20_000);
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: poison } });
		const cut = await eventually(() => row(id), (r) => settled(r), "the refused turn to settle", 20_000);
		expect(cut.cutCause).toBe("provider");
		const refusedSession = cut.acpSessionId ?? "";

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId, skip: true });
		expect(res.status).toBe(200);
		await eventually(async () => promptsWith(hold).filter((p) => p.includes(mark)), (p) => p.length === 1, "the skip prompt to be held", 25_000);
		const skipping = await row(id);
		expect(skipping.acpSessionId).not.toBe(refusedSession);

		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		releaseRun(hold, pl.fakeState);
		await pl.boot();
		// Recovery comes due on its own 30 s delay; nothing here moves it.
		const done = await eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null, "the recovered skip to complete", 70_000);

		expect(done.cutTurnId).toBeNull();
		// The recovered job holds the skip's prompt, never the refused text, and never the refused session.
		const recovered = promptsWith(hold).filter((p) => p.includes(mark) && !p.startsWith("You name threads."));
		expect(recovered).toHaveLength(2);
		expect(promptsWith(poison).filter((p) => !p.startsWith("You name threads."))).toHaveLength(1);
		expect(sessionPrompts(refusedSession).filter((p) => p.includes(hold))).toEqual([]);
		expect(done.acpSessionId).not.toBe(refusedSession);
		const seeded = sessionPrompts(done.acpSessionId ?? "");
		expect(seeded.some((p) => p.includes(mark))).toBe(true);
		expect(seeded.some((p) => p.includes(poison))).toBe(false);
		expect((await events(id)).filter((e) => e.kind === "turn_set_aside")).toHaveLength(1);
	}, 120_000);

	// ----- r8-api: provider Resume and skip across every refused-prompt route (#1334 L3-03) -----


	const heldAtTool = (id: string) =>
		eventually(
			() => events(id),
			(evs) => evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_held"),
			"the first turn to be held",
			30_000,
		);

	/** A chat held after its first tool, so a message sent Now becomes the job's second prompt. */
	async function heldChat(tag: string, session = "provider-report-once") {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const id = await pl.startChat(`Slow books-${tag} fake-session:${session} ${hold}`);
		await heldAtTool(id);
		return { id, hold };
	}

	/** `heldChat`, started by an alert and ending in a report. */
	async function heldReportRun(tag: string, session = "provider-report-once") {
		const am = await startFakeAlertmanager();
		try {
			const service = `books-${tag}`;
			await pl.serviceWithRepo(service);
			const hold = `hold-${randomUUID().slice(0, 8)}`;
			const alert = am.fire({
				labels: { alertname: `Slow fake-session:${session} ${hold}`, service, severity: "medium" },
				annotations: { summary: "p99 of GET /books above 2s" },
			});
			expect((await am.post(pl.webhookUrl, pl.webhookToken, { only: [alert.fingerprint] })).status).toBeLessThan(300);
			const [incident] = await eventually(() => pl.incidentFor(alert.fingerprint), (found) => found.length === 1, "an incident carrying the alert");
			await pl.api(`/incidents/${incident.id}/investigate`, { method: "POST", body: { accessLevel: "supervised" } });
			const [started] = await eventually(() => pl.investigations(incident.id), (runs) => runs.length === 1, "the run started");
			await heldAtTool(started.id);
			return { id: started.id, hold };
		} finally {
			await am.close();
		}
	}

	/** Each held-run scenario on an ordinary chat and on an alert's report run. */
	const TURNS = [
		{
			arm: "chat",
			start: heldChat,
			ends: "with no report",
			report: null,
			skipNote: SKIP_NOTE,
			// The fresh session's seed quotes the first message, hold key and all.
			skipReleasedBy: (hold: string) => hold,
			restartLine: (text: string) => `You were answering: "${text}". Answer it.`,
			followUp: {},
			filesOf: (r: { id: string; incidentId: string | null }) => `/threads/${r.id}/attachments`,
		},
		// Alert runs only: this arm, heldReportRun and SKIP_REPORT_NOTE.
		{
			arm: "alert report",
			start: heldReportRun,
			ends: "with its report",
			report: expect.stringContaining("ix_books_owner_lower_title"),
			skipNote: SKIP_REPORT_NOTE,
			// Its prompt carries the note, not the hold key.
			skipReleasedBy: () => "Continue the investigation from your last step.",
			restartLine: (text: string) => `You were acting on: "${text}". Carry on with it.`,
			followUp: { kind: "continue" },
			filesOf: (r: { id: string; incidentId: string | null }) => `/incidents/${r.incidentId}/attachments`,
		},
	];

	const ended = (r: { status: string; liveTurn: unknown }) => !["pending", "running"].includes(r.status) && r.liveTurn === null;

	it.each(TURNS)("Resume of a message sent Now during a held first turn and refused (CodeRabbit r4881342749) sends the message again verbatim with no restart note, and the run ends completed $ends ($arm)", async ({ start, report }) => {
		const { id } = await start("resume");
		const b = `PL-POISON-B-report-${Date.now()}`;
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: b, mode: "now" } });
		const cut = await eventually(() => row(id), (r) => settled(r), "B to be refused", 30_000);
		expect(cut.cutCause).toBe("provider");
		const [first] = promptsWith(b);
		expect(promptsWith(b)).toHaveLength(1);

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		const done = await eventually(() => row(id), (r) => ended(r) && r.cutTurnId !== cut.cutTurnId, "the resumed turn to end", 40_000);

		const sent = promptsWith(b);
		expect(sent).toHaveLength(2);
		expect(sent[1]).not.toContain("refused");
		expect(sent[1]).not.toContain("PrismaLens is sending it again");
		expect(sent[1]).toBe(first);
		expect(done).toMatchObject({ status: "completed", cutTurnId: null, error: null });
		expect(done.report).toEqual(report);
	}, 90_000);

	it.each(TURNS)("skip: true on a message refused during a held first turn sends the skip note once and completes $ends, and the row shows no refusal text once no cut exists ($arm)", async ({ start, report, skipNote, skipReleasedBy }) => {
		const { id, hold } = await start("skip");
		const b = `PL-POISON-B-skip-${Date.now()}`;
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: b, mode: "now" } });
		const cut = await eventually(() => row(id), (r) => settled(r), "B to be refused", 30_000);
		expect(cut.error).toContain("refused");
		// The skip opens a fresh session that plays the script's first turn, which holds.
		releaseRun(skipReleasedBy(hold), pl.fakeState);
		const notesBefore = promptsWith(skipNote).length;

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId, skip: true });
		expect(res.status).toBe(200);
		const seen: Awaited<ReturnType<typeof row>>[] = [];
		const done = await eventually(
			async () => {
				const r = await row(id);
				seen.push(r);
				return r;
			},
			(r) => ended(r) && r.cutTurnId === null,
			"the skip to end",
			40_000,
		);

		expect(promptsWith(skipNote)).toHaveLength(notesBefore + 1);
		expect(promptsWith(b)).toHaveLength(1);
		expect(seen.filter((r) => r.cutTurnId === null && /refused/i.test(r.error ?? ""))).toEqual([]);
		expect(done).toMatchObject({ status: "completed", error: null });
		expect(done.report).toEqual(report);
	}, 90_000);

	it.each(TURNS)("an ordinary message after a provider cut on a thread whose first turn completed $ends settles with error null ($arm)", async ({ start, report }) => {
		const { id, hold } = await start("after-first");
		releaseRun(hold, pl.fakeState);
		const first = await eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null, "the first turn to complete", 40_000);
		expect(first.report).toEqual(report);
		const b = `PL-POISON-after-first-${Date.now()}`;
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: b } });
		const cut = await eventually(() => row(id), (r) => settled(r), "the follow-up to be refused", 30_000);
		expect(cut.cutCause).toBe("provider");
		expect(cut.error).toContain("Not resumed: ");

		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: "PL-ORDINARY thanks, what next?" } });
		const done = await eventually(() => row(id), (r) => ended(r) && r.cutTurnId === null, "the ordinary message to settle", 40_000);

		expect(done).toMatchObject({ status: "completed", cutTurnId: null, cutCause: null, error: null });
	}, 120_000);

	it.each(TURNS)("a follow-up sent while the first turn's job is still running returns 202 resumed, reaches the agent once on the same job and ends completed $ends ($arm)", async ({ start, report }) => {
		const { id, hold } = await start("job-finishing");
		const prisma = await pl.prisma();
		const jobRow = () => prisma.job.findUniqueOrThrow({ where: { investigationId: id } });
		const old = await jobRow();
		const followUp = `PL-FOLLOWUP-job-finishing-${Date.now()}`;

		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		let armed = false;
		let observedRunning = false;
		const complete = PrismaJobStore.prototype.complete;
		const terminal = vi.spyOn(PrismaJobStore.prototype, "complete").mockImplementation(async function (
			this: PrismaJobStore,
			...args: Parameters<PrismaJobStore["complete"]>
		) {
			if (args[0] === old.id && !held) {
				held = true;
				await gate;
			}
			return complete.apply(this, args);
		});
		const noteWrite = liveChanges.noteWrite.bind(liveChanges);
		const reads = vi.spyOn(liveChanges, "noteWrite").mockImplementation((...args) => {
			const [model, operation, query, result] = args;
			if (
				armed &&
				model === "Job" &&
				operation.startsWith("find") &&
				(query as { where?: { investigationId?: string } }).where?.investigationId === id &&
				(result as { status?: string } | null)?.status === "running"
			) {
				observedRunning = true;
				release();
			}
			return noteWrite(...args);
		});
		try {
			releaseRun(hold, pl.fakeState);
			await eventually(
				async () => ({ held, run: await row(id) }),
				(r) => r.held && r.run.status === "completed" && r.run.liveTurn === null,
				"the first turn to complete with its job's terminal write held",
				40_000,
			);
			expect((await jobRow()).status).toBe("running");

			armed = true;
			const res = await pl.fetchAs("POST", `${threadPath(id)}/messages`, { text: followUp });
			expect({ status: res.status, body: await res.json() }).toEqual({ status: 202, body: { state: "resumed" } });
			expect(observedRunning).toBe(true);

			const done = await eventually(
				async () => ({ run: await row(id), job: await jobRow() }),
				(r) => r.job.status === "succeeded" && ended(r.run),
				"the follow-up to end",
				40_000,
			);
			expect(done.job.id).toBe(old.id);
			expect(done.run).toMatchObject({ status: "completed", liveTurn: null, cutTurnId: null, cutCause: null, error: null });
			expect(done.run.report).toEqual(report);
			expect(promptsWith(followUp).filter((p) => !p.startsWith("You name threads."))).toHaveLength(1);
		} finally {
			release();
			reads.mockRestore();
			terminal.mockRestore();
		}
	}, 120_000);

	it("skip: true on a thread's first prompt returns 409 with the exact message and sets nothing aside", async () => {
		const id = await startThread("provider-refuse-first", `PL-FIRST-skip-${Date.now()}`);
		const cut = await eventually(() => row(id), (r) => settled(r), "the first prompt to be refused", 25_000);
		expect(cut.cutCause).toBe("provider");
		const lastSeq = (await events(id)).at(-1)?.seq;

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId, skip: true });

		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ message: NOTHING_BEFORE });
		const after = await events(id);
		expect(after.filter((e) => e.kind === "turn_set_aside")).toEqual([]);
		expect(after.at(-1)?.seq).toBe(lastSeq);
		expect(await row(id)).toMatchObject({ cutTurnId: cut.cutTurnId, cutCause: "provider" });
	}, 40_000);

	it("two tabs' skips sent together: the one that loses gets 409 This turn is already resuming, not the stale-tab message", async () => {
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember PL-MARK-twotab${Date.now()} fake-session:provider-skip-cancel` },
		});
		const initial = await eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null, "turn 1 to complete", 20_000);
		await pl.api(`${threadPath(initial.id)}/messages`, { method: "POST", body: { text: `PL-POISON-twotab-${Date.now()}` } });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the refused turn to settle", 25_000);
		const body = { turnId: cut.cutTurnId, skip: true };

		// This script holds the skip's prompt until the turn is cancelled.
		const [one, two] = await Promise.all([
			pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, body),
			pl.fetchAs("POST", `${threadPath(initial.id)}/resume`, body),
		]);
		const [won, lost] = one.status === 200 ? [one, two] : [two, one];

		expect(won.status).toBe(200);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({ message: ALREADY_RESUMING });
		await pl.api(`${threadPath(initial.id)}/cancel`, { method: "POST" });
	}, 60_000);
	// ----- r8-api batch B: routes by message shape, chains, seeds and recovery -----

	type Block = { type: string; text?: string; data?: string };
	/** Every prompt the fake agents received, with its blocks, in order. */
	function wire(): { sessionId: string; prompt: Block[] }[] {
		let raw = "";
		try {
			raw = readFileSync(join(pl.fakeState, "prompts.jsonl"), "utf8");
		} catch {
			return [];
		}
		return raw
			.split(/\r?\n/)
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { sessionId: string; prompt: Block[] });
	}
	const blocksWith = (marker: string) =>
		wire()
			.filter((w) => w.prompt.some((b) => b.text?.includes(marker)) && !w.prompt.some((b) => b.text?.startsWith("You name threads.")))
			.map((w) => w.prompt);
	const textOf = (blocks: Block[]) => blocks.map((b) => b.text ?? "").join("");

	async function startOn(fixture: string, mark: string) {
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember ${mark} fake-session:${fixture}` },
		});
		return eventually(() => row(id), (r) => r.status === "completed" && r.liveTurn === null, "turn 1 to complete", 20_000);
	}
	const send = (id: string, body: Record<string, unknown>) =>
		pl.api(`${threadPath(id)}/messages`, { method: "POST", body });
	const resume = (id: string, turnId: string | null, skip = false) =>
		pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId, ...(skip ? { skip: true } : {}) });
	const PNG = Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
		"base64",
	);

	it("Resume of a refused /cmd that is the job's own message sends a command turn whose only text is the command", async () => {
		const initial = await startOn("provider-poison", `PL-MARK-cmdjob${Date.now()}`);
		const cmd = `/explain PL-POISON-cmdjob-${Date.now()}`;
		await send(initial.id, { text: cmd });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the command to be refused", 25_000);
		expect(cut.cutCause).toBe("provider");

		expect((await resume(initial.id, cut.cutTurnId)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => settled(r, cut.cutTurnId), "the command to go again", 25_000);

		expect(blocksWith(cmd)).toEqual([[{ type: "text", text: cmd }], [{ type: "text", text: cmd }]]);
	}, 60_000);

	it("Resume of a refused command turn inside a batch sends a command turn whose only text is the command", async () => {
		const mark = `PL-MARK-cmdbatch${Date.now()}`;
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const cmd = `/explain PL-POISON-C-cmdbatch-${Date.now()}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember ${mark} fake-session:provider-poison-held ${hold}` },
		});
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		await send(id, { text: `PL-B-queued-cmdbatch-${Date.now()}`, mode: "queue" });
		await send(id, { text: cmd, mode: "now" });
		const cut = await eventually(() => row(id), (r) => settled(r), "the batched command to be refused", 25_000);
		releaseRun(hold, pl.fakeState);
		expect(cut.cutCause).toBe("provider");

		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		await eventually(() => row(id), (r) => settled(r, cut.cutTurnId), "the command to go again", 25_000);

		expect(blocksWith(cmd)).toEqual([[{ type: "text", text: cmd }], [{ type: "text", text: cmd }]]);
	}, 60_000);

	it("Resume of a refused idle /compact sends a command turn whose only text is the command", async () => {
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
		try {
			const initial = await startOn("provider-poison-compact", `PL-MARK-compact${Date.now()}`);
			const focus = `PL-keep-index-${Date.now()}`;
			await pl.api(`${threadPath(initial.id)}/compact`, { method: "POST", body: { instructions: focus } });
			const cut = await eventually(() => row(initial.id), (r) => settled(r), "the compaction to be refused", 25_000);
			expect(cut.cutCause).toBe("provider");

			expect((await resume(initial.id, cut.cutTurnId)).status).toBe(200);
			await eventually(() => row(initial.id), (r) => ended(r) && r.cutTurnId !== cut.cutTurnId, "the compaction to go again", 25_000);

			expect(blocksWith(focus)).toEqual([[{ type: "text", text: `/compact ${focus}` }], [{ type: "text", text: `/compact ${focus}` }]]);
		} finally {
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
		}
	}, 60_000);

	it("Resume of a refused later message with an inline file puts the fenced file at the offset it was placed in the original text", async () => {
		const initial = await startOn("provider-poison", `PL-MARK-inline${Date.now()}`);
		const file = await pl.upload(`/threads/${initial.id}/attachments`, "pods: 3\n", "notes");
		const poison = `PL-POISON-inline-${Date.now()}`;
		const head = "look at ";
		await send(initial.id, { text: `${head}and then answer ${poison}`, attachments: [file.id], attachmentsAt: [head.length] });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		const [first] = blocksWith(poison).map(textOf);
		expect(first?.indexOf("<<<ATTACHMENT")).toBe(head.length + 2);

		expect((await resume(initial.id, cut.cutTurnId)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => settled(r, cut.cutTurnId), "the message to go again", 25_000);

		const sent = blocksWith(poison).map(textOf);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.slice(0, head.length)).toBe(head);
		expect(sent[1]?.indexOf("<<<ATTACHMENT")).toBe(head.length + 2);
		expect(sent[1]?.split("<<<ATTACHMENT").length - 1).toBe(1);
		expect(sent[1]).toBe(first);
	}, 60_000);

	it("Resume of a refused later message with an image and a quote sends the image and the quote text again with it", async () => {
		const initial = await startOn("provider-poison-images", `PL-MARK-image${Date.now()}`);
		const image = await pl.uploadFile(`/threads/${initial.id}/attachments`, new File([PNG], "shot.png", { type: "image/png" }));
		const poison = `PL-POISON-image-${Date.now()}`;
		const quoted = `PL-QUOTE-body-${Date.now()}`;
		await send(initial.id, {
			text: `what is in this? ${poison}`,
			attachments: [image.id],
			quotes: [{ source: { threadId: initial.id, kind: "transcript" }, text: quoted }],
		});
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		const [first] = blocksWith(poison);
		expect(first?.filter((b) => b.type === "image")).toHaveLength(1);
		expect(textOf(first ?? [])).toContain(quoted);

		expect((await resume(initial.id, cut.cutTurnId)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => settled(r, cut.cutTurnId), "the message to go again", 25_000);

		const sent = blocksWith(poison);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.filter((b) => b.type === "image")).toEqual(first?.filter((b) => b.type === "image"));
		expect(textOf(sent[1] ?? [])).toContain(quoted);
		expect(textOf(sent[1] ?? [])).not.toContain("refused");
	}, 60_000);

	it("a refused prompt resumed twice goes out the same both times, with no note nested in it", async () => {
		const initial = await startOn("provider-poison", `PL-MARK-chain${Date.now()}`);
		const poison = `PL-POISON-chain-${Date.now()}`;
		await send(initial.id, { text: poison });
		const first = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		expect((await resume(initial.id, first.cutTurnId)).status).toBe(200);
		const second = await eventually(() => row(initial.id), (r) => settled(r, first.cutTurnId), "the first Resume to be refused", 25_000);
		expect((await resume(initial.id, second.cutTurnId)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => settled(r, second.cutTurnId), "the second Resume to be refused", 25_000);

		const sent = blocksWith(poison).map(textOf);
		expect(sent).toHaveLength(3);
		expect(sent[1]).toBe(sent[0]);
		expect(sent[2]).toBe(sent[0]);
	}, 90_000);

	/** A supervised first prompt carrying `file`: the composer's route, then an alert's Investigate. */
	const FIRST_FILE = [
		{
			arm: "chat",
			body: "PL-FILE-BODY-chat pods: 3\n",
			start: async (text: string) => {
				const draftKey = randomUUID();
				const file = await pl.upload(`/threads/drafts/${draftKey}/attachments`, text, "notes");
				const { investigationId } = await pl.api<{ investigationId: string }>("/threads", {
					method: "POST",
					body: {
						subject: { kind: "none" },
						text: "BooksSlow fake-session:provider-refuse-first",
						accessLevel: "supervised",
						attachments: [file.id],
						draftKey,
					},
				});
				return investigationId;
			},
			carries: ["BooksSlow"],
		},
		// Alert runs only.
		{
			arm: "alert report",
			body: "PL-FILE-BODY-alert pods: 3\n",
			start: async (text: string) => {
				const am = await startFakeAlertmanager();
				try {
					await pl.serviceWithRepo("books-first-file");
					const alert = am.fire({
						labels: { alertname: "BooksSlow fake-session:provider-refuse-first", service: "books-first-file", severity: "medium" },
						annotations: { summary: "p99 of GET /books above 2s" },
					});
					expect((await am.post(pl.webhookUrl, pl.webhookToken, { only: [alert.fingerprint] })).status).toBeLessThan(300);
					const [incident] = await eventually(() => pl.incidentFor(alert.fingerprint), (found) => found.length === 1, "an incident carrying the alert");
					const file = await pl.upload(`/incidents/${incident.id}/attachments`, text, "notes");
					await pl.api(`/incidents/${incident.id}/investigate`, { method: "POST", body: { accessLevel: "supervised", attachments: [file.id] } });
					const [run] = await eventually(() => pl.investigations(incident.id), (runs) => runs.length === 1, "the run started");
					return run.id;
				} finally {
					await am.close();
				}
			},
			carries: ["BooksSlow", "FIRING ALERT\n<<<ALERT_PAYLOAD", "THIS RUN"],
		},
	];

	it.each(FIRST_FILE)("a refused first prompt with a text file goes again with its own prompt text and the file fenced once ($arm)", async ({ arm, body, start, carries }) => {
		// Claude's system prompt holds the standing instructions, leaving THIS RUN in the turn.
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
		onTestFinished(async () => {
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
		});
		const id = await start(body);
		const cut = await eventually(() => row(id), (r) => settled(r), "the first prompt to be refused", 30_000);
		const marker = body.split(" ")[0] as string;

		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		await eventually(async () => promptsWith(marker), (p) => p.length === 2, "the first prompt to go again", 30_000);

		const sent = promptsWith(marker);
		// An alert takes a fresh context snapshot on resume. Only the initial run lists its read copies.
		const prompt = (text: string) => arm === "chat" ? text : text
			.replace(/^(  PrismaLens read this before the run, at )[\dT:.Z-]+\.$/m, "$1<time>.")
			.replace(/^  Read copies are in \.prismalens\/runs\/[\da-f-]+\/ in your working directory \(read-only\):\n  - nothing was read\n/m, "")
			.replace(/^(  WINDOW  [\dT:.Z-]+ \u2192 )[\dT:.Z-]+$/m, "$1<time>");
		expect(prompt(sent[1] ?? "")).toBe(prompt(sent[0] ?? ""));
		expect(sent[1]).toContain(`>>>\n${body}\n<<<END ATTACHMENT>>>`);
		expect(sent[1]?.split("<<<END ATTACHMENT>>>").length - 1).toBe(1);
		expect(sent[1]?.split("<<<ATTACHMENT").length - 1).toBe(1);
		expect(sent[1]?.split(marker).length - 1).toBe(1);
		expect(carries.filter((part) => !sent[1]?.includes(part))).toEqual([]);
	}, 90_000);

	it.each(TURNS)("a refused follow-up to a stopped first turn goes again with the shared instructions once and its file again ($arm)", async ({ arm, start, followUp, filesOf }) => {
		// An agent with a system-prompt slot takes the instructions there; OpenCode takes them in its first prompt.
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "opencode" } });
		const { id } = await start("continue-shared");
		await pl.api(`${threadPath(id)}/cancel`, { method: "POST" });
		const done = await eventually(() => row(id), (r) => ended(r), "the held run to be cancelled", 40_000);
		const instructions = `PL-SHARED-INSTR cite the runbook ${Date.now()}`;
		await pl.api("/settings/agents/shared-set", { method: "PATCH", body: { instructions, instructionsFor: [done.harness] } });
		try {
			const file = await pl.upload(filesOf(done), "PL-CONT-FILE pods: 3\n", "notes");
			const poison = `PL-POISON-continue-${arm.replace(" ", "-")}-${Date.now()}`;
			await send(id, { text: `check the pods then ${poison}`, ...followUp, attachments: [file.id] });
			const cut = await eventually(() => row(id), (r) => settled(r) && r.cutCause === "provider", "the follow-up to be refused", 30_000);
			expect(promptsWith(poison).filter((p) => p.includes(instructions))).toHaveLength(1);

			expect((await resume(id, cut.cutTurnId)).status).toBe(200);
			await eventually(async () => promptsWith(poison), (p) => p.length === 2, "the message to go again", 40_000);

			const sent = wire()
				.map((w) => textOf(w.prompt))
				.filter((t) => t.includes(poison));
			expect(sent).toHaveLength(2);
			expect(sent[1]?.split(instructions).length - 1).toBe(1);
			expect(sent[1]).toContain("PL-CONT-FILE pods: 3\n");
			expect(sent[1]?.split("PL-CONT-FILE").length - 1).toBe(1);
		} finally {
			await pl.api("/settings/agents/shared-set", { method: "PATCH", body: { instructions: "", instructionsFor: [] } });
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
		}
	}, 120_000);

	it("Resume of a prompt refused after a tool ran sends a note that does not quote the message and ends Carry on from your last step.", async () => {
		const initial = await startOn("provider-poison-after-tool", `PL-MARK-toolran${Date.now()}`);
		const poison = `PL-POISON-toolran-${Date.now()}`;
		await send(initial.id, { text: poison });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		expect(cut.error).toBe(
			`Not resumed: ${HARNESS_REGISTRY[initial.harness as HarnessId].label}'s model provider refused to go on ("Provider refused request (400): bad message"). Resume carries on from the last step, or carry on without it.`,
		);

		expect((await resume(initial.id, cut.cutTurnId)).status).toBe(200);
		await eventually(async () => promptsWith("Carry on from your last step."), (p) => p.length === 1, "the note to reach the agent", 25_000);

		const [note] = promptsWith("Carry on from your last step.");
		expect(note).toContain("Confirm a state-changing command did not take effect before repeating it.");
		expect(note?.endsWith("Carry on from your last step.")).toBe(true);
		expect(note).not.toContain(poison);
		expect(note).not.toContain("The message it refused was");
		expect(promptsWith(poison)).toHaveLength(1);
	}, 60_000);

	it("the skip note is system-written: not the user's message in the transcript, and no later seed carries it as User:", async () => {
		const mark = `PL-MARK-notevoice${Date.now()}`;
		const initial = await startPoisonThread(mark);
		await send(initial.id, { text: `PL-POISON-notevoice-${Date.now()}` });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the refused turn to settle", 25_000);
		expect((await resume(initial.id, cut.cutTurnId, true)).status).toBe(200);
		const skipped = await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);

		const note = said(await events(initial.id)).find(
			(e) => e.kind === "operator_message" && e.text?.startsWith("Your previous request failed at the model provider and was set aside"),
		);
		expect(note).toBeDefined();
		expect(systemWritten(note as Parameters<typeof systemWritten>[0])).toBe(true);

		await send(initial.id, { text: "PL-RECALL after the skip note", fresh: true });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== skipped.acpSessionId,
			"the fresh session to answer",
			25_000,
		);
		const seeded = sessionPrompts(fresh.acpSessionId ?? "");
		expect(seeded.some((p) => p.includes(mark))).toBe(true);
		expect(seeded.filter((p) => p.includes(`User: ${note?.text}`))).toEqual([]);
	}, 90_000);

	it("a skip after a failed Resume leaves the original message out of the next skip session and the next fresh summary", async () => {
		const mark = `PL-MARK-chainskip${Date.now()}`;
		const poison = `PL-POISON-chainskip-${Date.now()}`;
		const initial = await startPoisonThread(mark);
		await send(initial.id, { text: poison });
		const first = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		expect((await resume(initial.id, first.cutTurnId)).status).toBe(200);
		const second = await eventually(() => row(initial.id), (r) => settled(r, first.cutTurnId), "the Resume to be refused", 25_000);

		expect((await resume(initial.id, second.cutTurnId, true)).status).toBe(200);
		const skipped = await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);
		expect(sessionPrompts(skipped.acpSessionId ?? "").filter((p) => p.includes(poison))).toEqual([]);

		await send(initial.id, { text: "PL-RECALL chain skip", fresh: true });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== skipped.acpSessionId,
			"the fresh session to answer",
			25_000,
		);
		const seeded = sessionPrompts(fresh.acpSessionId ?? "");
		expect(seeded.some((p) => p.includes(mark))).toBe(true);
		expect(seeded.filter((p) => p.includes(poison))).toEqual([]);
		const asides = (await events(initial.id)).filter((e) => e.kind === "turn_set_aside");
		const original = said(await events(initial.id)).find((e) => e.kind === "operator_message" && e.delivered === true && e.text === poison);
		expect(asides).toHaveLength(1);
		expect(asides[0]).toMatchObject({ fromSeq: original?.seq });
	}, 120_000);

	it("a skip of a refused command turn that is the job's own message leaves the command line out of every later seed", async () => {
		const mark = `PL-MARK-cmdskip${Date.now()}`;
		const initial = await startPoisonThread(mark);
		const cmd = `/explain PL-POISON-cmdskip-${Date.now()}`;
		await send(initial.id, { text: cmd });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the command to be refused", 25_000);
		const before = said(await events(initial.id)).find((e) => e.kind === "operator_message" && e.delivered === true && e.text === cmd);

		expect((await resume(initial.id, cut.cutTurnId, true)).status).toBe(200);
		const skipped = await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);
		expect(sessionPrompts(skipped.acpSessionId ?? "").filter((p) => p.includes(cmd))).toEqual([]);

		await send(initial.id, { text: "PL-RECALL command skip", fresh: true });
		const fresh = await eventually(
			() => row(initial.id),
			(r) => r.status === "completed" && r.liveTurn === null && r.acpSessionId !== skipped.acpSessionId,
			"the fresh session to answer",
			25_000,
		);
		expect(sessionPrompts(fresh.acpSessionId ?? "").filter((p) => p.includes(cmd))).toEqual([]);
		const asides = (await events(initial.id)).filter((e) => e.kind === "turn_set_aside");
		expect(asides).toHaveLength(1);
		expect(asides[0]).toMatchObject({ fromSeq: before?.seq });
	}, 120_000);

	it("a rate limit, then the provider refusing the same prompt, then skip sets aside from the original message", async () => {
		const mark = `PL-MARK-ratelimit${Date.now()}`;
		const poison = `PL-POISON-ratelimit-${Date.now()}`;
		const initial = await startOn("provider-ratelimit-refuse", mark);
		await send(initial.id, { text: poison });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused after its retry", 40_000);
		expect(cut.cutCause).toBe("provider");
		const all = said(await events(initial.id));
		const original = all.find((e) => e.kind === "operator_message" && e.delivered === true && e.text === poison);
		expect(all.filter((e) => e.kind === "turn_input" && (e as unknown as { attempt?: number }).attempt === 2)).toHaveLength(1);

		expect((await resume(initial.id, cut.cutTurnId, true)).status).toBe(200);
		const skipped = await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);

		const asides = (await events(initial.id)).filter((e) => e.kind === "turn_set_aside");
		expect(asides).toHaveLength(1);
		expect(asides[0]).toMatchObject({ fromSeq: original?.seq });
		expect(sessionPrompts(skipped.acpSessionId ?? "").filter((p) => p.includes(poison))).toEqual([]);
	}, 90_000);

	it.each(TURNS)("a restart while a resent message runs tells the agent which message it was on ($arm)", async ({ start, restartLine }) => {
		const { id } = await start("restart-b", "provider-report-resend-held");
		const b = `PL-POISON-B-restart-${Date.now()}`;
		await send(id, { text: b, mode: "now" });
		const cut = await eventually(() => row(id), (r) => settled(r), "B to be refused", 30_000);
		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		await eventually(async () => promptsWith(b), (p) => p.length === 2, "B to go again and be held", 30_000);

		const before = wire().length;
		const { acpSessionId } = await row(id);
		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		await pl.boot();
		const [note] = await eventually(
			async () => wire().slice(before).filter((w) => w.sessionId === acpSessionId).map((w) => textOf(w.prompt)),
			(sent) => sent.length === 1,
			"the restart note to reach the agent",
			90_000,
		);
		expect(note).toContain(restartLine(b));
		expect(promptsWith("The message it refused was")).toEqual([]);
	}, 180_000);

	it("a refusal on the second turn of a skip job, then Resume, loads the session the skip job opened and forks no new one", async () => {
		setFakeCapability("fork", true, pl.fakeState);
		await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
		setFakeAgentVersion("0.109.0", pl.fakeState);
		try {
			const initial = await startOn("provider-skip-slow", `PL-MARK-skipfork${Date.now()}`);
			await send(initial.id, { text: `PL-POISON-skipfork-B-${Date.now()}` });
			const cut = await eventually(() => row(initial.id), (r) => settled(r), "B to be refused", 25_000);
			expect((await resume(initial.id, cut.cutTurnId, true)).status).toBe(200);
			const c = `PL-POISON-skipfork-C-${Date.now()}`;
			await send(initial.id, { text: c, mode: "queue" });
			const second = await eventually(() => row(initial.id), (r) => settled(r, cut.cutTurnId), "C to be refused as the skip job's second prompt", 40_000);
			const skipSession = second.acpSessionId;
			expect(skipSession).not.toBe(initial.acpSessionId);
			const forks = fakeForks(pl.fakeState).length;
			const opens = () =>
				readFileSync(join(pl.fakeState, "opens.jsonl"), "utf8")
					.split(/\r?\n/)
					.filter(Boolean)
					.map((l) => JSON.parse(l) as { method: string; sessionId: string });
			const opened = opens().length;

			expect((await resume(initial.id, second.cutTurnId)).status).toBe(200);
			await eventually(async () => promptsWith(c), (p) => p.length === 2, "C to go again", 30_000);

			expect(opens().slice(opened)).toEqual([{ method: "session/load", sessionId: skipSession, at: expect.any(Number) }]);
			expect(fakeForks(pl.fakeState)).toHaveLength(forks);
		} finally {
			setFakeCapability("fork", false, pl.fakeState);
			await pl.api("/settings/harness", { method: "PATCH", body: { harness: "auto" } });
			setFakeAgentVersion(null, pl.fakeState);
		}
	}, 120_000);

	it("a batch of three queued messages and a Now message, each valid alone with seven 8,000-character quotes, goes again whole after a refusal: every message with its own quote text (CodeRabbit review 6290763397)", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember PL-MARK-cap${Date.now()} fake-session:provider-poison-held ${hold}` },
		});
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		const poison = `PL-POISON-D-now-cap-${Date.now()}`;
		// The scripted agent refuses on the last paragraph, which here is the Now message's last quote.
		const quoteText = (tag: string, i: number) => `${tag}${i}-${tag === "QD" && i === 6 ? poison : ""}`.padEnd(8000, "x");
		const quotes = (tag: string) =>
			Array.from({ length: 7 }, (_, i) => ({ source: { threadId: id, kind: "transcript" }, text: quoteText(tag, i) }));
		const stamp = Date.now();
		const texts = { QA: `A says look at the pods ${stamp}`, QB: `B says check the logs ${stamp}`, QC: `C says read the runbook ${stamp}`, QD: `D says go ahead ${stamp}` };
		await send(id, { text: texts.QA, mode: "queue", quotes: quotes("QA") });
		await send(id, { text: texts.QB, mode: "queue", quotes: quotes("QB") });
		await send(id, { text: texts.QC, mode: "queue", quotes: quotes("QC") });
		await send(id, { text: texts.QD, mode: "now", quotes: quotes("QD") });
		const cut = await eventually(() => row(id), (r) => settled(r), "the batch to be refused", 30_000);
		releaseRun(hold, pl.fakeState);
		expect(cut.cutCause).toBe("provider");

		const res = await resume(id, cut.cutTurnId);
		expect(res.status).toBe(200);
		await eventually(async () => blocksWith(texts.QD), (p) => p.length === 2, "the whole batch to reach the agent again", 40_000);

		const sent = blocksWith(texts.QD).map(textOf);
		expect(sent[1]?.length).toBeGreaterThan(200_000);
		const at = (needle: string) => sent[1]?.indexOf(needle) ?? -1;
		// Each message's text, then all seven of its own quotes in full, then the next message.
		const order = ["QA", "QB", "QC", "QD"].flatMap((tag) => [
			texts[tag as keyof typeof texts],
			...Array.from({ length: 7 }, (_, i) => quoteText(tag, i)),
		]);
		expect(order).toHaveLength(32);
		expect(order.map(at).filter((n) => n < 0)).toEqual([]);
		expect(order.map(at)).toEqual([...order.map(at)].sort((x, y) => x - y));
		expect(sent[1]).not.toContain("refused");
	}, 120_000);
	// ----- r9: the rerun of a first message that the provider refuses again is cut again -----

	/** The row's error for a refusal before any tool ran: the message goes again, or it is skipped. */
	const refusedNoTool = (harness: string | null) =>
		`Not resumed: ${HARNESS_REGISTRY[harness as HarnessId].label}'s model provider refused the message ("Provider refused request (400): bad message"). Resume sends it again, or carry on without it.`;

	/** Resume of a first-message cut, the rerun refused again: what the row says once it settles. */
	async function secondRefusal(id: string, cut: { cutTurnId: string | null }, firstPrompts: () => string[]) {
		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		await eventually(async () => firstPrompts(), (p) => p.length === 2, "the first message to go again", 40_000);
		return eventually(() => row(id), (r) => settled(r, cut.cutTurnId), "the rerun to be cut again", 40_000);
	}

	it("a skip of a message refused as a later prompt of an earlier skip job sets aside from that message, not from the first skipped one, and leaves the skip's own response outside", async () => {
		const initial = await startOn("provider-skip-slow", `PL-MARK-skipchain${Date.now()}`);
		const b = `PL-POISON-skipchain-B-${Date.now()}`;
		await send(initial.id, { text: b });
		const cutB = await eventually(() => row(initial.id), (r) => settled(r), "B to be refused", 25_000);
		const bSeq = said(await events(initial.id)).find((e) => e.kind === "operator_message" && e.delivered === true && e.text === b)?.seq;
		expect((await resume(initial.id, cutB.cutTurnId, true)).status).toBe(200);
		// The skip note's prompt answers after 4 s: C queues behind it and goes out as the skip job's next prompt.
		const c = `PL-POISON-skipchain-C-${Date.now()}`;
		await send(initial.id, { text: c, mode: "queue" });
		const cutC = await eventually(() => row(initial.id), (r) => settled(r, cutB.cutTurnId), "C to be refused as the skip job's second prompt", 40_000);
		const beforeSkipC = said(await events(initial.id));
		const cSeq = beforeSkipC.find((e) => e.kind === "operator_message" && e.delivered === true && e.text === c)?.seq;
		const answer = beforeSkipC.find((e) => JSON.stringify(e).includes("Ready after the skip."));
		expect(bSeq).toEqual(expect.any(Number));
		expect(cSeq).toEqual(expect.any(Number));
		expect(answer?.seq).toEqual(expect.any(Number));
		expect(answer?.seq).toBeLessThan(cSeq as number);

		expect((await resume(initial.id, cutC.cutTurnId, true)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "C's skip to complete", 40_000);

		const asides = (await events(initial.id)).filter((e) => e.kind === "turn_set_aside");
		expect(asides).toHaveLength(2);
		expect(asides[1]).toMatchObject({ kind: "turn_set_aside", fromSeq: cSeq, turnId: cutC.cutTurnId });
		expect(asides[1].fromSeq as number).toBeGreaterThan(answer?.seq as number);
	}, 120_000);

	it("skip: true on a first message refused again on Resume returns 409 with the exact message and sets nothing aside", async () => {
		const poison = `PL-POISON-firstagain-${Date.now()}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `${poison} fake-session:provider-poison` },
		});
		const cut = await eventually(() => row(id), (r) => settled(r), "the first message to be refused", 25_000);
		const again = await secondRefusal(id, cut, () => promptsWith(poison).filter((p) => !p.startsWith("You name threads.")));
		const lastSeq = (await events(id)).at(-1)?.seq;

		const res = await resume(id, again.cutTurnId, true);

		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ message: NOTHING_BEFORE });
		const after = await events(id);
		expect(after.filter((e) => e.kind === "turn_set_aside")).toEqual([]);
		expect(after.at(-1)?.seq).toBe(lastSeq);
		expect(await row(id)).toMatchObject({ cutTurnId: again.cutTurnId, cutCause: "provider" });
	}, 120_000);

	it("a skip, then a switch to another agent, hands off the skip note under PrismaLens's own messages and keeps the user's messages in the numbered list", async () => {
		const mark = `PL-MARK-skipswitch${Date.now()}`;
		const poison = `PL-POISON-skipswitch-${Date.now()}`;
		const initial = await startOn("provider-poison", mark);
		const was = initial.harness as HarnessId;
		const to: HarnessId = was === "opencode" ? "claude-code" : "opencode";
		const good = `PL-GOOD-skipswitch-${Date.now()}`;
		await send(initial.id, { text: good });
		await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the good message to be answered", 25_000);
		await send(initial.id, { text: poison });
		const cut = await eventually(() => row(initial.id), (r) => settled(r), "the message to be refused", 25_000);
		expect((await resume(initial.id, cut.cutTurnId, true)).status).toBe(200);
		await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.cutTurnId === null, "the skip to complete", 25_000);

		const next = `PL-SWITCH-next-${Date.now()}`;
		await send(initial.id, { text: next, harness: to });
		await eventually(() => row(initial.id), (r) => r.status === "completed" && r.liveTurn === null && r.harness === to, "the new agent to answer", 40_000);

		const [handoff] = promptsWith(next);
		expect(handoff).toContain("You are taking over an investigation");
		const [userPart, ownPart] = (handoff ?? "").split("## PrismaLens's own messages\n");
		expect(userPart).toMatch(new RegExp(`## The user's messages[^\\n]*\\n1\\. Remember ${mark} [^\\n]*\\n2\\. ${good}\\n`));
		expect(userPart).not.toContain(poison);
		expect(userPart).not.toContain(SKIP_NOTE);
		expect(ownPart).toContain(`- ${SKIP_NOTE}`);
	}, 120_000);

	it("a chat thread's first message refused again on Resume is cut again with a new turn id, and a second Resume sends it a third time", async () => {
		const poison = `PL-POISON-rerun-${Date.now()}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `${poison} fake-session:provider-poison` },
		});
		const cut = await eventually(() => row(id), (r) => settled(r), "the first message to be refused", 25_000);
		const agentPrompts = () => promptsWith(poison).filter((p) => !p.startsWith("You name threads."));

		const again = await secondRefusal(id, cut, agentPrompts);

		expect(again.cutCause).toBe("provider");
		expect(again.cutTurnId).toEqual(expect.any(String));
		expect(again.cutTurnId).not.toBe(cut.cutTurnId);
		expect(again.error).toBe(refusedNoTool(again.harness));
		expect((await resume(id, again.cutTurnId)).status).toBe(200);
		await eventually(async () => agentPrompts(), (p) => p.length === 3, "the first message to go a third time", 40_000);
	}, 120_000);

	it("a project thread's first prompt refused again on Resume is cut again with a new turn id, and a second Resume sends it a third time", async () => {
		const id = await startOnProject("books-rerun", "BooksRerun fake-session:provider-refuse-first");
		const cut = await eventually(() => row(id), (r) => settled(r), "the first prompt to be refused", 30_000);
		const agentPrompts = () => promptsWith("BooksRerun").filter((p) => !p.startsWith("You name threads."));

		const again = await secondRefusal(id, cut, agentPrompts);

		expect(again.cutCause).toBe("provider");
		expect(again.cutTurnId).toEqual(expect.any(String));
		expect(again.cutTurnId).not.toBe(cut.cutTurnId);
		expect(again.error).toBe(refusedNoTool(again.harness));
		expect((await resume(id, again.cutTurnId)).status).toBe(200);
		await eventually(async () => agentPrompts(), (p) => p.length === 3, "the first prompt to go a third time", 40_000);
	}, 150_000);

	// ----- r9: CodeRabbit r4881997285 and r4882022172 -----

	it.each(TURNS)("Resume of a message queued during the first turn and refused (CodeRabbit r4881997285) sends it again verbatim with no note, and the run ends completed $ends ($arm)", async ({ start, report }) => {
		const { id, hold } = await start("resume-queued");
		const b = `PL-POISON-B-queued-${Date.now()}`;
		await send(id, { text: b, mode: "queue" });
		releaseRun(hold, pl.fakeState);
		const cut = await eventually(() => row(id), (r) => settled(r), "the queued message to be refused", 40_000);
		expect(cut.cutCause).toBe("provider");
		const [first] = promptsWith(b);
		expect(promptsWith(b)).toHaveLength(1);

		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		const done = await eventually(() => row(id), (r) => ended(r) && r.cutTurnId !== cut.cutTurnId, "the resumed turn to end", 40_000);

		const sent = promptsWith(b);
		expect(sent).toHaveLength(2);
		expect(sent[1]).not.toContain("Your model provider");
		expect(sent[1]).not.toContain("PrismaLens is sending it again");
		expect(sent[1]).toBe(first);
		expect(done).toMatchObject({ status: "completed", cutTurnId: null, error: null });
		expect(done.report).toEqual(report);
	}, 120_000);

	it("Resume of a later prompt queued while the first turn was held, with an image and a reference (CodeRabbit r4882022172), sends the image and the reference's composed text again", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `Remember PL-MARK-heldimage${Date.now()} fake-session:provider-poison-held-images ${hold}` },
		});
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => e.kind === "tool_result" && (e.result as { toolCallId?: string })?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		const image = await pl.uploadFile(`/threads/${id}/attachments`, new File([PNG], "shot.png", { type: "image/png" }));
		const label = `PL-REF-${Date.now()}`;
		const text = `what is in this? PL-B-queued-image-${Date.now()}`;
		await send(id, { text, mode: "queue", attachments: [image.id], references: [{ kind: "thread", id, label }] });
		releaseRun(hold, pl.fakeState);
		const cut = await eventually(() => row(id), (r) => settled(r), "the queued prompt to be refused", 30_000);
		expect(cut.cutCause).toBe("provider");
		const [first] = blocksWith(text);
		expect(first?.filter((b) => b.type === "image")).toHaveLength(1);
		expect(textOf(first ?? [])).toContain(`thread "${label}"`);

		expect((await resume(id, cut.cutTurnId)).status).toBe(200);
		await eventually(async () => blocksWith(text), (p) => p.length === 2, "the queued prompt to go again", 30_000);

		const sent = blocksWith(text);
		expect(sent[1]?.filter((b) => b.type === "image")).toEqual(first?.filter((b) => b.type === "image"));
		expect(textOf(sent[1] ?? [])).toContain("Referenced:");
		expect(textOf(sent[1] ?? [])).toContain(`thread "${label}"`);
		expect(textOf(sent[1] ?? [])).not.toContain("Your model provider");
	}, 90_000);

});

describe("Recorded-agent scenarios for provider stops and restart (#1101)", () => {
	it.each([
		{ sessionName: "api-credit", mode: "out_of_credit", toolId: "toolu_credit" },
		{ sessionName: "api-key-rejected", mode: "key_rejected", toolId: "toolu_key" },
		{ sessionName: "api-spend-cap", mode: "spend_cap", toolId: "call_cap" },
	])(
		"Blocked: $sessionName -> $mode ($toolId)",
		async ({ sessionName, mode, toolId }) => {
			const id = await startThread(sessionName);
			const stopped = await waitForStop(id);
			expect(stopped).toMatchObject({ status: "failed", endReason: "blocked" });

			const ses = await session(id);
			expect(ses.limit).toMatchObject({ mode, autoResume: true });
			expect(ses.limit?.nextAttemptAt).toBeUndefined();

			const all = await events(id);
			assertPartialTranscript(all, toolId);

			const lastError = [...all].reverse().find((e) => e.kind === "error");
			expect((lastError?.failure as { mode?: string })?.mode).toBe(mode);

			const blockedEvents = all.filter((e) => e.kind === "provider_blocked");
			expect(blockedEvents).toHaveLength(1);
			expect(blockedEvents[0]).toMatchObject({ mode });
			expect(all.filter((e) => e.kind === "resume_scheduled")).toHaveLength(0);

			// Restart, then process(now + 24 h). The status, endReason and session.limit are identical, no resumed event.
			await pl.stop();
			await pl.boot();
			const now = Date.now();
			await (await pl.sessions()).process(new Date(now + 24 * 60 * 60_000));

			const afterBoot = await pl.investigation(id);
			expect(afterBoot).toMatchObject({ status: "failed", endReason: "blocked" });
			expect((await session(id)).limit).toMatchObject({ mode, autoResume: true });
			expect((await session(id)).limit?.nextAttemptAt).toBeUndefined();
			const evsAfterBoot = await events(id);
			expect(evsAfterBoot.filter((e) => e.kind === "resumed"), `Events after boot: ${JSON.stringify(evsAfterBoot, null, 2)}`).toHaveLength(0);

			// POST retry-now resumes the turn once: one resumed, operator_message starting with UNBLOCKED_NOTE.
			await pl.api(`${threadPath(id)}/retry-now`, { method: "POST" });

			const completed = await eventually(
				() => pl.investigation(id),
				(i) => i.status === "completed",
				"the thread to complete after retry-now",
				30_000,
			);
			expect(completed.status).toBe("completed");
			expect((await session(id)).limit).toBeUndefined();

			const evsCompleted = await events(id);
			const resumedEvents = evsCompleted.filter((e) => e.kind === "resumed");
			expect(resumedEvents).toHaveLength(1);
			const opMessages = evsCompleted.filter(
				(e) =>
					e.kind === "operator_message" &&
					typeof e.text === "string" &&
					e.text.startsWith(UNBLOCKED_NOTE),
			);
			expect(opMessages).toHaveLength(1);

			// A second retry-now answers 409
			await expect(
				pl.api(`${threadPath(id)}/retry-now`, { method: "POST" }),
			).rejects.toThrow(/409/);
		},
		120_000,
	);

	it("api-rate-limit (retry-after 90 s): limited, attempts 2 of 5, restarts with same nextAttemptAt, resumes and completes", async () => {
		const id = await startThread("api-rate-limit");
		const stopped = await waitForStop(id);
		expect(stopped).toMatchObject({ status: "failed", endReason: "limited" });

		const ses = await session(id);
		expect(ses.limit).toMatchObject({
			mode: "rate_limited",
			attempts: 2,
			maxAttempts: 5,
		});

		const all = await events(id);
		assertPartialTranscript(all, "toolu_rate");

		const limitEv = all.find((e) => e.kind === "usage_limit");
		expect(limitEv).toMatchObject({ kind: "usage_limit", mode: "rate_limited" });
		const limitTs = Date.parse(limitEv!.ts as string);
		const nextAttemptTs = Date.parse(ses.limit!.nextAttemptAt as string);
		const diffSeconds = Math.round((nextAttemptTs - limitTs) / 1000);
		expect(Math.abs(diffSeconds - 90)).toBeLessThanOrEqual(2);

		// Restart; the same nextAttemptAt
		await pl.stop();
		await pl.boot();
		const afterRestartSes = await session(id);
		expect(afterRestartSes.limit?.nextAttemptAt).toBe(ses.limit!.nextAttemptAt);

		// process(nextAttemptAt + 1 s) twice: exactly one resumed, one operator_message starting with PROVIDER_BACK_NOTE, thread completes
		const processTime = new Date(nextAttemptTs + 1000);
		const sessions = await pl.sessions();
		await sessions.process(processTime);
		await sessions.process(processTime);

		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);
		expect(completed.status).toBe("completed");

		const afterEvents = await events(id);
		expect(afterEvents.filter((e) => e.kind === "resumed")).toHaveLength(1);
		const notes = afterEvents.filter(
			(e) =>
				e.kind === "operator_message" &&
				typeof e.text === "string" &&
				e.text.startsWith(PROVIDER_BACK_NOTE),
		);
		expect(notes).toHaveLength(1);
	}, 120_000);

	it("api-rate-limit-short: completes with no usage_limit, one provider_retry that waits then succeeds on try 2, and turn_usage", async () => {
		const id = await startThread("api-rate-limit-short");
		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);
		expect(completed.status).toBe("completed");

		const all = await events(id);
		assertPartialTranscript(all, "toolu_short");

		expect(all.filter((e) => e.kind === "usage_limit")).toHaveLength(0);

		const retries = all.filter((e) => e.kind === "provider_retry");
		// Each provider call keeps its outcome: try 2 is waited for, then recorded as gone through.
		expect(retries.map((e) => [e.mode, e.attempt, e.maxAttempts, e.phase])).toEqual([
			["rate_limited", 2, 5, "waiting"],
			["rate_limited", 2, 5, "succeeded"],
		]);

		const turnUsageEvents = all.filter((e) => e.kind === "turn_usage");
		expect(turnUsageEvents).toHaveLength(1);
		expect(turnUsageEvents[0]?.usage).toEqual({
			model: "claude-sonnet-5-5",
			inputTokens: 1200,
			outputTokens: 340,
			cacheReadTokens: 800,
			cacheWriteTokens: 60,
			totalTokens: 2400,
		});
	}, 120_000);

	it("api-overloaded: completes with overloaded provider_retry waits for tries 2 and 3, and try 3 succeeding", async () => {
		const id = await startThread("api-overloaded");
		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);
		expect(completed.status).toBe("completed");

		const all = await events(id);
		assertPartialTranscript(all, "toolu_busy");

		const retries = all.filter((e) => e.kind === "provider_retry");
		expect(retries.map((e) => [e.mode, e.attempt, e.phase])).toEqual([
			["overloaded", 2, "waiting"],
			["overloaded", 3, "waiting"],
			["overloaded", 3, "succeeded"],
		]);
	}, 120_000);

	it("api-overloaded-gave-up: endReason limited, session.limit gaveUp, 4 provider_retry events, retry-now resumes and completes", async () => {
		const id = await startThread("api-overloaded-gave-up");
		const stopped = await waitForStop(id);
		expect(stopped).toMatchObject({ status: "failed", endReason: "limited" });

		const ses = await session(id);
		expect(ses.limit).toMatchObject({ mode: "overloaded", gaveUp: true });

		const all = await events(id);
		assertPartialTranscript(all, "toolu_busy5");

		const scheduled = all.filter((e) => e.kind === "resume_scheduled");
		expect(scheduled).toHaveLength(1);
		expect(scheduled[0]).toMatchObject({ gaveUp: true, maxAttempts: 5 });

		const retries = all.filter((e) => e.kind === "provider_retry");
		expect(retries.map((e) => [e.mode, e.attempt, e.phase])).toEqual(
			[2, 3, 4, 5].map((n) => ["overloaded", n, "waiting"]),
		);

		// retry-now resumes it once and it completes
		await pl.api(`${threadPath(id)}/retry-now`, { method: "POST" });
		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete after retry-now",
			30_000,
		);
		expect(completed.status).toBe("completed");
		const afterEvents = await events(id);
		expect(afterEvents.filter((e) => e.kind === "resumed")).toHaveLength(1);
	}, 120_000);

	it("provider-drop: completes after one overloaded provider_retry that waits then succeeds on try 2", async () => {
		const id = await startThread("provider-drop");
		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);
		expect(completed.status).toBe("completed");

		const all = await events(id);
		assertPartialTranscript(all, "toolu_drop");

		const retries = all.filter((e) => e.kind === "provider_retry");
		expect(retries.map((e) => [e.mode, e.attempt, e.maxAttempts, e.phase])).toEqual([
			["overloaded", 2, 5, "waiting"],
			["overloaded", 2, 5, "succeeded"],
		]);
	}, 120_000);

	it("limit-mid-turn: resetsAt is next 06:10 Europe/London, restart preserves, process resumes with LIMIT_RESET_NOTE", async () => {
		const id = await startThread("limit-mid-turn");
		const stopped = await waitForStop(id);
		expect(stopped).toMatchObject({ status: "failed", endReason: "limited" });

		const all = await events(id);
		assertPartialTranscript(all, "toolu_limit");

		const limitEv = all.find((e) => e.kind === "usage_limit");
		// The plain line is what every surface shows; the agent's words, reset and all, stay as raw (#1101).
		expect(limitEv).toMatchObject({
			kind: "usage_limit",
			window: "session",
			text: "OpenCode reached its session limit",
			raw: "Internal error: You've hit your session limit · resets 6:10am (Europe/London)",
		});

		const limitTs = new Date(limitEv!.ts as string);
		const expectedReset = parseReset(
			limitEv!.raw as string,
			limitTs,
			"claude-code",
		);
		expect(expectedReset).not.toBeNull();
		expect(expectedReset!.toISOString()).toBe(next0610London(limitTs).toISOString());

		const ses = await session(id);
		expect(ses.limit?.resetsAt).toBe(expectedReset!.toISOString());

		// Restart: the same resetsAt and nextAttemptAt
		await pl.stop();
		await pl.boot();
		const afterSes = await session(id);
		expect(afterSes.limit?.resetsAt).toBe(ses.limit!.resetsAt);
		expect(afterSes.limit?.nextAttemptAt).toBe(ses.limit!.nextAttemptAt);

		// process(reset + 3 min) twice: one resumed (reason: limit_reset), one operator_message starting with LIMIT_RESET_NOTE
		const processTime = new Date(expectedReset!.getTime() + 3 * 60_000);
		const sessions = await pl.sessions();
		await sessions.process(processTime);
		await sessions.process(processTime);

		const completed = await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);
		expect(completed.status).toBe("completed");

		const afterEvents = await events(id);
		const resumedEvents = afterEvents.filter((e) => e.kind === "resumed");
		expect(resumedEvents).toHaveLength(1);
		expect(resumedEvents[0]).toMatchObject({ reason: "limit_reset" });

		const notes = afterEvents.filter(
			(e) =>
				e.kind === "operator_message" &&
				typeof e.text === "string" &&
				e.text.startsWith(LIMIT_RESET_NOTE),
		);
		expect(notes).toHaveLength(1);
	}, 120_000);

	it("crash boundary (a): crash after resumed event before admission admits exactly once on next process", async () => {
		const id = await startThread("api-rate-limit");
		await waitForStop(id);
		const ses = await session(id);
		const nextAttemptTs = Date.parse(ses.limit!.nextAttemptAt as string);

		const { DispatchService } = await import(
			"../../src/infrastructure/dispatch/dispatch.service.js"
		);
		// An unresolved service makes the spy throw, which fails the test.
		const dispatch = pl.resolve<DispatchService>(DispatchService);
		const crash = vi
			.spyOn(dispatch!, "resumeInvestigation")
			.mockRejectedValueOnce(new Error("crash before admission"));

		const processTime = new Date(nextAttemptTs + 1000);
		const sessions = await pl.sessions();
		await sessions.process(processTime);
		expect(crash).toHaveBeenCalledTimes(1);
		expect((await events(id)).filter((e) => e.kind === "resumed")).toHaveLength(1);
		expect((await pl.investigation(id)).status).toBe("failed");
		crash.mockRestore();

		// Next process resumes
		await sessions.process(processTime);

		await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"resumed run to complete",
			30_000,
		);

		const all = await events(id);
		expect(all.filter((e) => e.kind === "resumed")).toHaveLength(1);
		const notes = all.filter(
			(e) =>
				e.kind === "operator_message" &&
				typeof e.text === "string" &&
				e.text.startsWith(PROVIDER_BACK_NOTE),
		);
		expect(notes).toHaveLength(1);
	}, 120_000);

	it("crash boundary (b): queue delivery across a restart delivers note, interrupted turn and queued message once", async () => {
		const askText = "Inspect deploy history";
		const id = await startThread("api-rate-limit", askText);
		await waitForStop(id);

		const queuedMsg = "Then check the cache hit rate.";
		await pl.api(`${threadPath(id)}/auto-resume`, {
			method: "PUT",
			body: { on: true, message: queuedMsg },
		});

		// Restart
		await pl.stop();
		await pl.boot();

		const ses = await session(id);
		expect(ses.limit?.message).toBe(queuedMsg);

		const nextAttemptTs = Date.parse(ses.limit!.nextAttemptAt as string);
		const sessions = await pl.sessions();
		await sessions.process(new Date(nextAttemptTs + 1000));

		await eventually(
			() => pl.investigation(id),
			(i) => i.status === "completed",
			"the thread to complete",
			30_000,
		);

		const all = await events(id);
		const expectedFullText = `${PROVIDER_BACK_NOTE}\n\n${askText} fake-session:api-rate-limit\n\n${queuedMsg}`;
		const matching = all.filter(
			(e) => e.kind === "operator_message" && e.text === expectedFullText,
		);
		expect(matching).toHaveLength(1);
	}, 120_000);

	// #937: a restart cut off on the Windows runner leaves no harness receipt, so the run is failed, not resumed;
	// cause not yet found, so the Windows leg does not cover restart-resume.
	it("crash boundary (c): restart while resumed run is in flight records run_interrupted and does not re-fire wake", async () => {
		const id = await startThread("limit-crash-during-resume");
		await waitForStop(id);

		const allBefore = await events(id);
		const limitEv = allBefore.find((e) => e.kind === "usage_limit");
		const limitTs = new Date(limitEv!.ts as string);
		const expectedReset = parseReset(
			limitEv!.raw as string,
			limitTs,
			"claude-code",
		);
		expect(expectedReset).not.toBeNull();

		const processTime = new Date(expectedReset!.getTime() + 3 * 60_000);
		const sessions = await pl.sessions();
		await sessions.process(processTime);

		await eventually(
			() => events(id),
			(all) => all.filter((e) => e.kind === "turn_input").length === 2,
			"the resumed turn input to be recorded",
			30_000,
		);
		expect((await pl.investigation(id)).status).toBe("running");

		await pl.ranSince(new Date(Date.now() - 10 * 60_000));
		await pl.stop();
		await pl.boot();

		const allAfter = await events(id);
		const interrupted = allAfter.filter((e) => e.kind === "run_interrupted");
		expect(interrupted).toHaveLength(1);

		const notes = allAfter.filter(
			(e) =>
				e.kind === "operator_message" &&
				typeof e.text === "string" &&
				e.text.startsWith(LIMIT_RESET_NOTE),
		);
		expect(notes).toHaveLength(1);

		// The wake is not fired again: process(reset + 1 h) adds no resumed
		const freshSessions = await pl.sessions();
		await freshSessions.process(
			new Date(expectedReset!.getTime() + 60 * 60_000),
		);

		const finalEvents = await events(id);
		expect(finalEvents.filter((e) => e.kind === "resumed")).toHaveLength(1);
	}, 120_000);
});

/** The first 06:10 London wall time after `from`, computed apart from parseReset. */
function next0610London(from: Date): Date {
	const london = new Intl.DateTimeFormat("en-GB", {
		timeZone: "Europe/London",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	const hits: number[] = [];
	for (let day = -1; day <= 2; day++)
		for (const offsetHours of [0, 1]) {
			const at = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + day, 6 - offsetHours, 10);
			if (london.format(new Date(at)).endsWith(" 06:10") && at > from.getTime()) hits.push(at);
		}
	return new Date(Math.min(...hits));
}
