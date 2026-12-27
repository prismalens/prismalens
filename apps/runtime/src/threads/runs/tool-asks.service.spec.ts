// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ASK_REFUSAL, type PendingAsk } from "@prismalens/wire";
import { describe, expect, it, vi } from "vitest";
import { CHECKOUT_BUSY } from "../dispatch/checkout-lease.js";
import { FollowUpRefused } from "../dispatch/dispatch.service.js";
import { FOLDER_BUSY } from "../dispatch/folder-lock.js";
import { AskConflict, AskForbidden } from "../asks/asks.contract.js";
import { askQuestions, askTools } from "../../transport/gateway/tools/asks.js";
import { answerText, secretNameRefusal, ToolAsksService } from "./tool-asks.service.js";

const THREAD = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ASK = "0b3c2f1e-1111-4222-8333-444455556666";

const question: PendingAsk = {
	askId: ASK,
	threadId: THREAD,
	kind: "question",
	requiresHost: true,
	source: { kind: "tool", tool: "pl_ask_user", requestId: ASK },
	title: "Roll back?",
	openedAt: new Date().toISOString(),
	questions: askQuestions([
		{
			question: "Roll back?",
			multiSelect: true,
			options: [{ label: "Yes" }, { label: "No", description: "Keep it" }],
		},
	]),
};

describe("pl_ask_user and pl_secret_request, their seams (#1024 spec B)", () => {
	it("Given a choice that only stands for the person's own words, Then the question leaves it out, unless no other choice is left", () => {
		const labels = (...options: string[]) =>
			askQuestions([
				{
					question: "Roll back?",
					multiSelect: false,
					options: options.map((label) => ({ label })),
				},
			])[0]?.options.map((o) => [o.id, o.label]);

		expect(labels("Yes", "Other (type it)", "Something else")).toEqual([["o1", "Yes"]]);
		expect(labels("Other", "Something else")).toEqual([
			["o1", "Other"],
			["o2", "Something else"],
		]);
	});

	it("Given an answer, Then the agent hears each question with the labels picked and the person's own words; a skipped or unanswered one says so", () => {
		expect(
			answerText({
				ask: question,
				outcome: "answered",
				answer: { kind: "question", answers: { q1: { options: ["o1", "o2"], other: "both" } } },
				closedAt: "",
			}),
		).toBe("The user answered your question (pl_ask_user):\n- Roll back? → Yes; No; both");
		expect(answerText({ ask: question, outcome: "declined", answer: { kind: "decline" }, closedAt: "" })).toBe(
			'The person skipped your question "Roll back?" (pl_ask_user) and gave no answer. Go on without one.',
		);
		expect(answerText({ ask: question, outcome: "expired", closedAt: "" })).toContain("was not answered: expired");
	});

	it("Given a variable name, Then only one shaped like an env var that PrismaLens does not set itself is taken", () => {
		expect(secretNameRefusal("BOOKS_API_TOKEN")).toBeNull();
		expect(secretNameRefusal("books token")).toMatch(/environment variable/);
		for (const own of ["PATH", "HOME", "PRISMALENS_DB_URL", "GIT_ASKPASS", "GH_TOKEN", "COPILOT_HOME", "OPENCODE_DB"])
			expect(secretNameRefusal(own), own).toMatch(/PrismaLens sets itself/);
	});

	it("Given a secret answer, Then a paired device is refused, an unknown request is a conflict, and a closed one never stores a value", async () => {
		const prisma = {
			secretRequested: {
				findUnique: vi.fn(async () => ({ threadId: THREAD, requestId: ASK, name: "X_TOKEN" })),
			},
			$transaction: vi.fn(),
		};
		const asks = { get: vi.fn(async () => ({ ask: question, closed: { outcome: "expired" } })) };
		const svc = new ToolAsksService(prisma as never, asks as never, {} as never, {} as never, {} as never);
		await expect(svc.answerSecret(THREAD, ASK, "v", false)).rejects.toThrow(new AskForbidden(ASK_REFUSAL.secret));
		await expect(svc.answerSecret("other-thread", ASK, "v", true)).rejects.toBeInstanceOf(AskConflict);
		await expect(svc.answerSecret(THREAD, ASK, "v", true)).rejects.toBeInstanceOf(AskConflict);
		expect(prisma.$transaction).not.toHaveBeenCalled();
	});

	it("Given the tools, Then each is an ask, pl_ask_user is left to agents that elicit, and a refusal comes back in the failure contract", async () => {
		const data = {
			question: vi.fn(async () => ({ error: "This run is gone." })),
			secret: vi.fn(async () => ({ error: "PATH is one PrismaLens sets itself; pick another name." })),
		};
		const [ask, secret] = askTools(data);
		expect(ask?.effect).toBe("ask");
		expect(ask?.serves).toMatchObject({ dock: true, notFor: ["claude-code", "codex"] });
		expect(secret?.serves.notFor).toBeUndefined();
		const ctx = { runId: THREAD, signal: new AbortController().signal };
		expect(
			await ask?.run({ questions: [{ question: "Q?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] }] }, ctx),
		).toMatchObject({ failure: { error: "run_ended" } });
		expect(await secret?.run({ name: "PATH", reason: "r" }, ctx)).toMatchObject({
			failure: { error: "invalid_input" },
		});
		expect(ask?.input.safeParse({ questions: [{ question: "Q?", options: [{ label: "only one" }] }] }).success).toBe(false);
		expect(
			ask?.input.safeParse({
				questions: [{ question: "Q?", options: [{ label: "A", preview: "x".repeat(4_001) }, { label: "B" }] }],
			}).success,
		).toBe(false);
	});

	it("Given a secret request, Then its ask expires like a question, so it never waits for good", async () => {
		const open = vi.fn(async () => ASK);
		const prisma = {
			secretRequested: { create: vi.fn(async () => ({})) },
			setting: { findUnique: vi.fn(async () => ({ value: "5" })) },
		};
		const svc = new ToolAsksService(
			prisma as never,
			{ open } as never,
			{} as never,
			{ findById: vi.fn(async () => ({ id: THREAD })) } as never,
			{} as never,
		);
		const before = Date.now();
		await svc.secret(THREAD, { name: "X_TOKEN", reason: "r" });
		const expiresAt = Date.parse((open.mock.calls[0] as unknown as [string, { expiresAt?: string }])[1].expiresAt ?? "");
		expect(expiresAt - before).toBeGreaterThanOrEqual(5 * 60_000 - 1_000);
		expect(expiresAt - before).toBeLessThanOrEqual(5 * 60_000 + 1_000);
	});

	/** The service over fakes: a thread in `status`, asks that close when told, and a dispatch that records. */
	function wired(status: string, send: "queued" | null = "queued", fileDelivery = false) {
		const closers = new Map<string, (c: unknown) => void>();
		const asks = {
			open: vi.fn(async () => ASK),
			onClosed: vi.fn((id: string, fn: (c: unknown) => void) => closers.set(id, fn)),
			get: vi.fn(async () => ({ ask: question, closed: null })),
			close: vi.fn(async () => null),
		};
		let settled: (id: string, result: { outcome: "succeeded" }) => Promise<void>;
		const dispatch = {
			onRunSettled: (listener: typeof settled) => { settled = listener; },
			finish: (id: string) => settled(id, { outcome: "succeeded" }),
			sendMessage: vi.fn(() => send),
			resumeThread: vi.fn(async () => true),
		};
		const tx = { secretRequested: { updateMany: vi.fn(async () => ({ count: 1 })), deleteMany: vi.fn(async () => ({})) } };
		const prisma = {
			setting: { findUnique: vi.fn(async () => null) },
			secretRequested: {
				create: vi.fn(async () => ({})),
				findMany: vi.fn(async () => [{ name: "X_TOKEN" }]),
				findUnique: vi.fn(async () => ({ threadId: THREAD, requestId: ASK, name: "X_TOKEN", fileDelivery })),
			},
			$transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
		};
		const threadRuns = { findById: vi.fn(async (id: string) => (id === THREAD ? { id, status } : null)) };
		const credentials = { encryptToBase64: vi.fn(() => "enc") };
		const svc = new ToolAsksService(prisma as never, asks as never, dispatch as never, threadRuns as never, credentials as never);
		const close = (id: string, outcome: string) =>
			closers.get(id)?.({ ask: question, outcome, ...(outcome === "answered" ? { answer: { kind: "question", answers: { q1: { options: ["o1"] } } } } : {}), closedAt: "" });
		return { svc, asks, dispatch, tx, prisma, close };
	}
	const settle = () => vi.advanceTimersByTimeAsync(0);

	it("Given a question to a live run, Then its answer is queued as a message; a finished run is continued for an answer or a skip, not for silence", async () => {
		const live = wired("running");
		expect(await live.svc.question(THREAD, question.questions ?? [])).toMatchObject({ askId: expect.any(String) });
		const askId = (live.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId;
		live.close(askId, "answered");
		await settle();
		expect(live.dispatch.sendMessage).toHaveBeenCalledWith(THREAD, { text: expect.stringContaining("→ Yes"), origin: { kind: "person" } }, "queue", [], expect.any(String));
		expect(live.dispatch.resumeThread).not.toHaveBeenCalled();

		const done = wired("completed");
		await done.svc.question(THREAD, question.questions ?? []);
		const id = (done.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId;
		done.close(id, "expired");
		await settle();
		expect(done.dispatch.resumeThread).not.toHaveBeenCalled();
		const again = wired("completed");
		await again.svc.question(THREAD, question.questions ?? []);
		again.close((again.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId, "answered");
		await settle();
		expect(again.dispatch.resumeThread).toHaveBeenCalledWith(THREAD, { text: expect.any(String), origin: { kind: "person" } }, "queue");
		const skipped = wired("completed");
		await skipped.svc.question(THREAD, question.questions ?? []);
		skipped.close((skipped.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId, "declined");
		await settle();
		expect(skipped.dispatch.resumeThread).toHaveBeenCalledWith(THREAD, { text: expect.stringContaining("Go on without one."), origin: { kind: "system" } }, "queue");
	});

	it("Given a question to a live run that nobody answered, Then the note that it ended is queued from PrismaLens, not the user", async () => {
		const live = wired("running");
		await live.svc.question(THREAD, question.questions ?? []);
		live.close((live.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId, "expired");
		await settle();
		expect(live.dispatch.sendMessage).toHaveBeenCalledWith(THREAD, { text: expect.any(String), origin: { kind: "system" } }, "queue", [], expect.any(String));
	});

	it("Given a live run that ended between the read and the send, Then the answer continues it instead", async () => {
		const h = wired("running", null);
		await h.svc.question(THREAD, question.questions ?? []);
		h.close((h.asks.open.mock.calls[0] as unknown as [string, { askId: string }])[1].askId, "answered");
		await settle();
		expect(h.dispatch.resumeThread).toHaveBeenCalled();
	});

	it("retries a file answer after a checkout becomes free and stops after admission", async () => {
		const { svc, dispatch } = wired("completed", "queued", true);
		svc.onModuleInit();
		dispatch.resumeThread.mockRejectedValueOnce(new FollowUpRefused(CHECKOUT_BUSY)).mockResolvedValueOnce(false);
		await svc.answerSecret(THREAD, ASK, "synthetic", true);
		await dispatch.finish("other");
		await dispatch.finish(THREAD);
		await dispatch.finish("other");
		expect(dispatch.resumeThread).toHaveBeenCalledTimes(3);
		expect(dispatch.resumeThread).toHaveBeenLastCalledWith(THREAD, { text: expect.stringContaining("$X_TOKEN"), origin: { kind: "person" } }, "queue");
	});

	it.each(["false", "throw"])("retries exactly once when the holder settles before admission returns %s", async (refusal) => {
		const { svc, dispatch } = wired("completed", "queued", true);
		svc.onModuleInit();
		dispatch.resumeThread.mockImplementationOnce(async () => {
			await dispatch.finish("holder");
			await dispatch.finish("other");
			if (refusal === "throw") throw new FollowUpRefused(FOLDER_BUSY);
			return false;
		});
		await svc.answerSecret(THREAD, ASK, "synthetic", true);
		expect(dispatch.resumeThread).toHaveBeenCalledTimes(2);
		expect(dispatch.resumeThread).toHaveBeenLastCalledWith(THREAD, { text: expect.stringContaining("$X_TOKEN"), origin: { kind: "person" } }, "queue");
		await dispatch.finish(THREAD);
		expect(dispatch.resumeThread).toHaveBeenCalledTimes(2);
	});

	it("Given a gone run, Then neither tool opens an ask", async () => {
		const h = wired("running");
		expect(await h.svc.question("gone", question.questions ?? [])).toEqual({ error: "This run is gone." });
		expect(await h.svc.secret("gone", { name: "X_TOKEN", reason: "r" })).toEqual({ error: "This run is gone." });
		expect(await h.svc.secret(THREAD, { name: "PATH", reason: "r" })).toMatchObject({ error: expect.stringContaining("sets itself") });
		expect(h.asks.open).not.toHaveBeenCalled();
	});

	it("Given the user's secret, Then it is stored encrypted, older values for the name go, the ask closes answered and the agent is told the name only", async () => {
		const h = wired("completed");
		await h.svc.answerSecret(THREAD, ASK, "s3cret", true);
		expect(h.tx.secretRequested.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ valueEnc: "enc" }) }));
		expect(h.tx.secretRequested.deleteMany).toHaveBeenCalled();
		expect(h.asks.close).toHaveBeenCalledWith(ASK, "answered");
		const told = (h.dispatch.resumeThread.mock.calls[0] as unknown as [string, { text: string }])[1].text;
		expect(told).toContain("X_TOKEN");
		expect(told).not.toContain("s3cret");
		h.tx.secretRequested.updateMany.mockResolvedValueOnce({ count: 0 });
		await expect(h.svc.answerSecret(THREAD, ASK, "s3cret", true)).rejects.toThrow(/no longer waiting/);
	});
});

