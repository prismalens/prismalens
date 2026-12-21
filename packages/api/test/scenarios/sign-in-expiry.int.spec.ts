// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { HARNESS_REGISTRY } from "@prismalens/config/harness";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun, setFakeOpenError } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { DispatchService } from "../../src/infrastructure/dispatch/dispatch.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 40_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 120_000);

afterEach(() => {
	setFakeOpenError(null, pl.fakeState);
	vi.unstubAllEnvs();
});

afterAll(async () => {
	await pl.dispose();
});

const NOT_RESUMED =
	"Not resumed: OpenCode's sign-in expired during this turn. Sign in, then Resume carries on from the last step.";
const SIGN_IN_NOTE = "Your sign-in expired during this turn, so it stopped part way";
const CONFIRM_NOTE = "confirm a state-changing command did not take effect before repeating it";
const ALREADY_RESUMING = "This turn is already resuming.";

type Event = {
	kind: string;
	reason?: string;
	turnId?: string;
	mode?: string;
	text?: string;
	by?: string;
	via?: { restart?: { cause?: string; by?: string } };
	[k: string]: unknown;
};

async function events(id: string): Promise<Event[]> {
	return (await pl.api<{ events: Event[] }>(`${threadPath(id)}/events?limit=200`)).events;
}

async function row(id: string) {
	return (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });
}

const settled = (r: { status: string; liveTurn: unknown; cutTurnId: string | null }) =>
	!["pending", "running"].includes(r.status) && r.liveTurn === null && r.cutTurnId !== null;

const done = (r: { status: string; liveTurn: unknown; cutTurnId: string | null }) =>
	r.status === "completed" && r.liveTurn === null && r.cutTurnId === null;

/** Every prompt the agent's session `sessionId` received, in order. */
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The follow-up's `toolu_lapse` result lands before the sign_in interruption. */
function expectToolBeforeCut(evs: Event[]) {
	const tool = evs.findIndex(
		(e) => (e.result as { toolCallId?: string } | undefined)?.toolCallId === "toolu_lapse",
	);
	const cut = evs.findIndex((e) => e.kind === "run_interrupted");
	expect(tool).toBeGreaterThan(-1);
	expect(cut).toBeGreaterThan(tool);
}

async function startThread(session: string, text: string): Promise<string> {
	const res = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: `${text} fake-session:${session}` },
	});
	return res.investigationId;
}

/** A thread whose first turn completed, the next message not yet sent. */
async function completedThread(session: string) {
	const id = await startThread(session, `Remember PL-MARK-${Date.now()}`);
	return eventually(() => row(id), (r) => done(r) && !!r.acpSessionId, "turn 1 to complete", 20_000);
}

/** Sends `text` as a follow-up and waits for the turn to be left cut. */
async function cutFollowUp(session: string, text: string) {
	const first = await completedThread(session);
	await pl.api(`${threadPath(first.id)}/messages`, { method: "POST", body: { text } });
	const cut = await eventually(() => row(first.id), (r) => settled(r), "the turn to be cut", 25_000);
	expect(cut).toMatchObject({ cutCause: "sign_in", cutTurnId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
	return { id: first.id, sessionId: first.acpSessionId ?? "", cut };
}

describe("A sign-in that expires mid-turn keeps the turn (#1334 L6)", () => {
	it.each([
		{ name: "-32000 Authentication required", marker: "PL-LAPSE-AUTH" },
		{ name: "-32000 Your login lapsed", marker: "PL-LAPSE-WORDS" },
	])(
		"a follow-up that runs a tool and then answers $name leaves one sign_in cut, the last event, and nothing resumes by itself",
		async ({ marker }) => {
			const text = `Run it ${marker}-${Date.now()}`;
			const { id, sessionId, cut } = await cutFollowUp("sign-in-lapse", text);
			const prompts = sessionPrompts(sessionId).length;
			// Give a wrongly started continuation the time it would take to open.
			await sleep(1_500);

			expect(await row(id)).toMatchObject({
				status: cut.status,
				endReason: "interrupted",
				cutCause: "sign_in",
				cutTurnId: cut.cutTurnId,
				error: NOT_RESUMED,
			});
			expect(cut.cutTurnId).toMatch(/^[0-9a-f-]{36}$/);
			const evs = await events(id);
			expect(evs.filter((e) => e.kind === "run_interrupted")).toHaveLength(1);
			expectToolBeforeCut(evs);
			expect(evs.at(-1)).toMatchObject({
				kind: "run_interrupted",
				reason: "sign_in",
				turnId: cut.cutTurnId,
			});
			expect(sessionPrompts(sessionId)).toHaveLength(prompts);
			expect(sessionPrompts(sessionId).filter((p) => p.includes(text))).toHaveLength(1);
		},
	);

	it("one Resume sends one prompt in the same session that says the sign-in expired, asks to confirm a state-changing command and quotes the message, and the thread completes", async () => {
		const text = `Run it PL-LAPSE-AUTH-${Date.now()}`;
		const { id, sessionId, cut } = await cutFollowUp("sign-in-lapse", text);
		const before = sessionPrompts(sessionId).length;

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		const again = await eventually(() => row(id), (r) => done(r), "the resumed turn to complete", 25_000);

		expect(again.acpSessionId).toBe(sessionId);
		const sent = sessionPrompts(sessionId).slice(before);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(SIGN_IN_NOTE);
		expect(sent[0]).toContain(CONFIRM_NOTE);
		expect(sent[0]).toContain(text);
		expect(again.cutCause).toBeNull();
		const marks = (await events(id)).filter(
			(e) => e.kind === "operator_message" && e.via?.restart?.cause === "sign_in",
		);
		expect(marks).toHaveLength(1);
		expect(marks[0]?.via?.restart?.by).toBe("operator");
	});

	it("Resume of a sign_in cut of a later prompt whose queued message placed a file inside its text keeps the sign-in note whole and sends the file once", async () => {
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const head = "look at ";
		const queued = `${head}PL-B-file-${Date.now()}`;
		const now = `PL-LAPSE-AUTH-C-now-${Date.now()}`;
		const id = await startThread("sign-in-lapse-held", `Remember PL-MARK-file${Date.now()} ${hold}`);
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => (e.result as { toolCallId?: string } | undefined)?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		const file = await pl.upload(`/threads/${id}/attachments`, "pods: 3\n", "notes");
		await pl.api(`${threadPath(id)}/messages`, {
			method: "POST",
			body: { text: queued, mode: "queue", attachments: [file.id], attachmentsAt: [head.length] },
		});
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: now, mode: "now" } });
		const cut = await eventually(() => row(id), (r) => settled(r), "the batched prompt to be cut", 25_000);
		releaseRun(hold, pl.fakeState);
		expect(cut.cutCause).toBe("sign_in");
		const sessionId = cut.acpSessionId ?? "";
		const before = sessionPrompts(sessionId).length;

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		await eventually(() => row(id), (r) => done(r), "the resumed turn to complete", 25_000);

		const sent = sessionPrompts(sessionId).slice(before);
		expect(sent).toHaveLength(1);
		const note = sent[0]?.indexOf(SIGN_IN_NOTE) ?? -1;
		expect(note).toBeGreaterThan(-1);
		expect(sent[0]?.slice(note, note + SIGN_IN_NOTE.length)).toBe(SIGN_IN_NOTE);
		expect(sent[0]?.split("<<<ATTACHMENT").length - 1).toBe(1);
		expect(sent[0]).toContain("pods: 3");
		expect(sent[0]).toContain(queued);
	});

	it("two Resumes at once answer one 200 and one 409 This turn is already resuming, and send one prompt in total", async () => {
		const text = `Run it PL-LAPSE-AUTH-${Date.now()}`;
		const { id, sessionId, cut } = await cutFollowUp("sign-in-lapse", text);
		const before = sessionPrompts(sessionId).length;

		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const dispatch = pl.resolve<DispatchService>(DispatchService)!;
		const admit = dispatch.withAdmission.bind(dispatch);
		let release!: () => void;
		const start = new Promise<void>((resolve) => { release = resolve; });
		let arrivals = 0;
		const admission = vi.spyOn(dispatch, "withAdmission").mockImplementation(async (thread, work) => {
			if (thread === id) {
				arrivals++;
				if (arrivals === 1) await vi.waitUntil(() => arrivals >= 2, { timeout: 10_000 });
				else if (arrivals === 2) await vi.waitUntil(() => arrivals >= 3, { timeout: 10_000 });
				else if (arrivals === 3) await start;
			}
			return admit(thread, work);
		});
		try {
			const resume = () => pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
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

		await eventually(() => row(id), (r) => done(r), "the resumed turn to complete", 25_000);
		expect(sessionPrompts(sessionId).slice(before)).toHaveLength(1);
	});

	it("an agent that exits after a tool with Not logged in is cut as sign_in, not agent_exit, continues nothing by itself, and one Resume sends one prompt with the sign-in warning", async () => {
		const text = `Run it PL-LAPSE-EXIT-${Date.now()}`;
		const { id, sessionId, cut } = await cutFollowUp("sign-in-lapse", text);
		// Give a wrongly started continuation the time it would take to open.
		await sleep(2_000);

		expect(await row(id)).toMatchObject({
			endReason: "interrupted",
			cutCause: "sign_in",
			cutTurnId: cut.cutTurnId,
		});
		const evs = await events(id);
		expect(evs.filter((e) => e.kind === "run_interrupted").map((e) => e.reason)).toEqual(["sign_in"]);
		expectToolBeforeCut(evs);
		expect(sessionPrompts(sessionId).filter((p) => p.includes(text))).toHaveLength(1);

		const before = sessionPrompts(sessionId).length;
		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		await eventually(() => row(id), (r) => done(r), "the resumed turn to complete", 25_000);

		const sent = sessionPrompts(sessionId).slice(before);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(SIGN_IN_NOTE);
		expect(sent[0]).toContain(CONFIRM_NOTE);
		expect(sent[0]).toContain(text);
	});

	it("a follow-up refused at reopen with -32000 is cut as sign_in and Resume sends the user's text once, as it was, with no sign-in warning", async () => {
		const first = await completedThread("echo");
		const text = `Check the reopen PL-REOPEN-${Date.now()}`;
		setFakeOpenError({ code: -32000, message: "Authentication required" }, pl.fakeState);
		await pl.api(`${threadPath(first.id)}/messages`, { method: "POST", body: { text } });
		const cut = await eventually(() => row(first.id), (r) => settled(r), "the reopen to be refused", 25_000);
		expect(cut.cutCause).toBe("sign_in");
		const sessionId = first.acpSessionId ?? "";
		expect(sessionPrompts(sessionId).filter((p) => p.includes(text))).toEqual([]);

		setFakeOpenError(null, pl.fakeState);
		const res = await pl.fetchAs("POST", `${threadPath(first.id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		await eventually(() => row(first.id), (r) => done(r), "the resumed turn to complete", 25_000);

		const sent = sessionPrompts(sessionId).filter((p) => p.includes(text));
		expect(sent).toEqual([text]);
		expect(sent[0]).not.toContain("sign-in expired");
	});

	it("a follow-up back to an isolated login whose saved session is refused at reopen is cut as sign_in naming that login, while the thread keeps its own", async () => {
		const instance = await pl.api<{ id: string }>("/settings/agent-instances", {
			method: "POST",
			body: { harness: "claude-code", label: "Switched" },
		});
		const first = await completedThread("echo");
		const followUp = async (body: Record<string, unknown>) => {
			await pl.api(`${threadPath(first.id)}/messages`, { method: "POST", body: { text: `Hop PL-HOP-${Date.now()}`, ...body } });
			return eventually(() => row(first.id), (r) => !["pending", "running"].includes(r.status) && r.liveTurn === null, "the follow-up to end", 25_000);
		};
		expect(await followUp({ harness: "claude-code", agentInstance: instance.id })).toMatchObject({ status: "completed", agentInstance: instance.id });
		expect(await followUp({ harness: first.harness })).toMatchObject({ status: "completed", harness: first.harness, agentInstance: null });

		setFakeOpenError({ code: -32000, message: "Authentication required" }, pl.fakeState);
		const cut = await followUp({ harness: "claude-code", agentInstance: instance.id });

		expect(cut).toMatchObject({ cutCause: "sign_in", harness: first.harness, agentInstance: null });
		const thread = await pl.api<{ cut: unknown }>(threadPath(first.id));
		expect(thread.cut).toEqual({
			turnId: cut.cutTurnId,
			cause: "sign_in",
			login: { harness: "claude-code", agentInstance: instance.id },
		});
	});

	it("a follow-up refused at reopen on a thread that lost events resumes with the sign-in warning, since its send cannot be ruled out", async () => {
		const first = await completedThread("echo");
		const text = `Check the reopen PL-REOPEN-LOST-${Date.now()}`;
		setFakeOpenError({ code: -32000, message: "Authentication required" }, pl.fakeState);
		await pl.api(`${threadPath(first.id)}/messages`, { method: "POST", body: { text } });
		const cut = await eventually(() => row(first.id), (r) => settled(r), "the reopen to be refused", 25_000);
		expect(cut.cutCause).toBe("sign_in");
		await (await pl.prisma()).investigation.update({ where: { id: first.id }, data: { eventsLost: 3 } });

		setFakeOpenError(null, pl.fakeState);
		const res = await pl.fetchAs("POST", `${threadPath(first.id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		await eventually(() => row(first.id), (r) => !["pending", "running"].includes(r.status) && r.liveTurn === null, "the resumed turn to settle", 25_000);

		const sent = sessionPrompts(first.acpSessionId ?? "").filter((p) => p.includes(text));
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(SIGN_IN_NOTE);
		expect(sent[0]).toContain(CONFIRM_NOTE);
	});

	it("an agent on an API key that answers -32000 Authentication required mid-turn is blocked as key_rejected, with no cut and no run_interrupted event", async () => {
		const key = HARNESS_REGISTRY.opencode.providerKeys[0];
		if (!key) throw new Error("OpenCode has no provider key");
		vi.stubEnv(key, "test-provider-key");
		const first = await completedThread("sign-in-lapse");
		await pl.api(`${threadPath(first.id)}/messages`, {
			method: "POST",
			body: { text: `Run it PL-LAPSE-AUTH-${Date.now()}` },
		});

		const blocked = await eventually(
			async () => (await events(first.id)).findLast((e) => e.kind === "provider_blocked"),
			(e) => e?.mode === "key_rejected",
			"the key_rejected stop",
			25_000,
		);
		expect(blocked).toMatchObject({ kind: "provider_blocked", mode: "key_rejected" });
		await eventually(
			() => row(first.id),
			(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
			"the run to settle",
			25_000,
		);
		// The cut is decided after the row settles.
		await sleep(1_000);

		expect(await row(first.id)).toMatchObject({ cutTurnId: null, cutCause: null });
		expect((await events(first.id)).filter((e) => e.kind === "run_interrupted")).toEqual([]);
	});

	it("a sign_in cut of a later prompt that carried queued B and Now C resumes with one prompt that quotes B and C, not the first message", async () => {
		const mark = `PL-MARK-held${Date.now()}`;
		const hold = `hold-${randomUUID().slice(0, 8)}`;
		const queued = `PL-B-queued-${Date.now()}`;
		const now = `PL-LAPSE-AUTH-C-now-${Date.now()}`;
		const id = await startThread("sign-in-lapse-held", `Remember ${mark} ${hold}`);
		await eventually(
			() => events(id),
			(evs) => evs.some((e) => (e.result as { toolCallId?: string } | undefined)?.toolCallId === "toolu_held"),
			"the first turn to be held",
			20_000,
		);
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: queued, mode: "queue" } });
		await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text: now, mode: "now" } });
		const cut = await eventually(() => row(id), (r) => settled(r), "the batched prompt to be cut", 25_000);
		releaseRun(hold, pl.fakeState);
		expect(cut.cutCause).toBe("sign_in");
		const sessionId = cut.acpSessionId ?? "";
		const before = sessionPrompts(sessionId).length;

		const res = await pl.fetchAs("POST", `${threadPath(id)}/resume`, { turnId: cut.cutTurnId });
		expect(res.status).toBe(200);
		await eventually(() => row(id), (r) => done(r), "the resumed turn to complete", 25_000);

		const sent = sessionPrompts(sessionId).slice(before);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain(SIGN_IN_NOTE);
		expect(sent[0]).toContain(queued);
		expect(sent[0]).toContain(now);
		expect(sent[0]).not.toContain(mark);
	});
});
