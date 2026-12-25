// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SteerPort } from "@prismalens/engine";
import { describe, expect, it, vi } from "vitest";
import type { RunSink } from "./dispatcher.js";
import { createInProcessRunner } from "./in-process-runner.js";
import type { ClaimedJob } from "./job-store.js";
import type { RunPorts } from "./run-ports.js";
import { fromPerson } from "./message-origin.js";

vi.mock("./investigation-run.js", () => ({
	default: vi.fn(),
}));

function job(payload: unknown): ClaimedJob {
	return {
		id: "job-1",
		kind: "thread-run",
		investigationId: "inv-1",
		payload: JSON.stringify(payload),
		priority: 3,
		attempts: 1,
	};
}

function sink(): RunSink {
	return { onEvent: vi.fn(), onStreamDone: vi.fn(), onProgress: vi.fn() };
}

const ports = {
	markAwaitingApproval: vi.fn(async () => {}),
} as unknown as RunPorts;

describe("createInProcessRunner", () => {
	it("throws synchronously on an unparseable payload, before any run starts", () => {
		const runner = createInProcessRunner(ports);
		const badJob: ClaimedJob = { ...job({}), payload: "{not json" };

		expect(() => runner(badJob, sink())).toThrow(/unparseable payload/);
	});

	it("resolves a succeeded outcome and closes the stream exactly once", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			await io.streamDone();
			return {
				success: true,
				investigationId: "inv-1",
				findings: {},
			};
		});

		const runner = createInProcessRunner(ports);
		const s = sink();
		const running = runner(job({ investigationId: "inv-1"}), s);
		const outcome = await running.done;

		expect(outcome).toEqual({ outcome: "succeeded" });
		expect(s.onStreamDone).toHaveBeenCalledTimes(1);
	});

	it("sends a stopped turn's end live with the name it is stored under, before the stream closes", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		const event = (seq: number, message: string) =>
			({ kind: "error", runId: "inv-1", branchId: "run", path: [], ts: "2026-01-01T00:00:00.000Z", seq, message }) as never;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			await io.emit(event(0, "the tool failed"));
			await io.emit(event(1, "investigation cancelled"));
			await io.streamDone();
			return { success: true, investigationId: "inv-1", findings: {} };
		});
		const by = { by: "app", id: "a1", name: "Helper" };
		const signed = vi.fn(async (_id: string, e: object) => ("message" in e && e.message === "investigation cancelled" ? { ...e, stoppedBy: by } : e));
		const live: unknown[] = [];
		const s = { ...sink(), onEvent: (e: unknown) => live.push(e), onStreamDone: () => live.push("done") } as RunSink;
		await createInProcessRunner({ ...ports, signed } as unknown as RunPorts)(job({ investigationId: "inv-1" }), s).done;
		expect(live).toEqual([event(0, "the tool failed"), { ...(event(1, "investigation cancelled") as object), stoppedBy: by }, "done"]);
		expect(signed.mock.calls.map(([id]) => id)).toEqual(["inv-1", "inv-1"]);
	});

	it("sends a stopped turn's end live without a name when the name can't be read", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		const end = { kind: "error", seq: 1, message: "investigation cancelled" } as never;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			await io.emit(end);
			return { success: true, investigationId: "inv-1", findings: {} };
		});
		const s = sink();
		const signed = async () => Promise.reject(new Error("busy"));
		expect(await createInProcessRunner({ ...ports, signed } as unknown as RunPorts)(job({ investigationId: "inv-1" }), s).done).toEqual({ outcome: "succeeded" });
		expect(s.onEvent).toHaveBeenCalledExactlyOnceWith(end);
	});

	it("resolves a failed outcome (with error) when the run rejects, and still closes the stream", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		vi.mocked(runInvestigationJob).mockRejectedValue(new Error("boom"));

		const runner = createInProcessRunner(ports);
		const s = sink();
		const running = runner(job({ investigationId: "inv-1"}), s);
		const outcome = await running.done;

		expect(outcome).toEqual({ outcome: "failed", error: "boom" });
		expect(s.onStreamDone).toHaveBeenCalledTimes(1);
	});

	it("resolves a cancelled outcome when the run returns errorType 'cancelled'", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		vi.mocked(runInvestigationJob).mockResolvedValue({
			success: false,
			investigationId: "inv-1",
			findings: {},
			error: "Investigation cancelled",
			errorType: "cancelled",
		});

		const runner = createInProcessRunner(ports);
		const running = runner(job({ investigationId: "inv-1"}), sink());
		const outcome = await running.done;

		expect(outcome).toEqual({
			outcome: "cancelled",
			error: "Investigation cancelled",
		});
	});

	it("records a message queued on a run that fails before its agent listens as not delivered, and refuses a later one", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let failRun = (_: Error) => {};
		vi.mocked(runInvestigationJob).mockImplementation(
			() =>
				new Promise((_, reject) => {
					failRun = reject;
				}),
		);
		const appendEvents = vi.fn(async () => {});
		const runner = createInProcessRunner({ ...ports, lastEventSeq: async () => 4, appendEvents } as unknown as RunPorts);
		const running = runner(job({ investigationId: "inv-1"}), sink());
		expect(running.message?.(fromPerson("The pool is full."), "queue", [], undefined, "m-1")).toBe("queued");
		failRun(new Error("no workspace"));
		expect(await running.done).toEqual({ outcome: "failed", error: "no workspace" });
		expect(appendEvents.mock.calls).toEqual([
			["inv-1", [expect.objectContaining({ kind: "operator_message", seq: 5, text: "The pool is full.", delivered: false, messageId: "m-1" })]],
		]);
		expect(running.message?.(fromPerson("Late."), "queue", [], undefined, "m-2")).toBeNull();
	});

	it("records another thread's unread message with its sender and its batch's senders", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let failRun = (_: Error) => {};
		vi.mocked(runInvestigationJob).mockImplementation(
			() =>
				new Promise((_, reject) => {
					failRun = reject;
				}),
		);
		const appendEvents = vi.fn(async () => {});
		const runner = createInProcessRunner({ ...ports, lastEventSeq: async () => 4, appendEvents } as unknown as RunPorts);
		const running = runner(job({ investigationId: "inv-1"}), sink());
		const origin = { kind: "child", id: "t2", name: "Check the db", link: "/threads/t2" } as const;
		const parts = [
			{ origin, text: "done" },
			{ origin: { kind: "system" }, text: "note" },
		] as const;
		expect(running.message?.({ text: "done\n\nnote", origin, parts: [...parts] }, "queue", [], undefined, "m-1")).toBe("queued");
		failRun(new Error("no workspace"));
		await running.done;
		expect(appendEvents.mock.calls).toEqual([
			["inv-1", [expect.objectContaining({ kind: "operator_message", text: "done\n\nnote", origin, parts, delivered: false, messageId: "m-1" })]],
		]);
	});

	it("cancel() and kill() both abort the run's signal", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let sawSignal: AbortSignal | undefined;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			sawSignal = io.signal;
			return new Promise(() => {}); // never resolves in this test
		});

		const runner = createInProcessRunner(ports);
		const running = runner(job({ investigationId: "inv-1"}), sink());
		await vi.waitFor(() => expect(sawSignal).toBeDefined());

		expect(sawSignal?.aborted).toBe(false);
		running.cancel();
		expect(sawSignal?.aborted).toBe(true);
	});

	it("answer() reaches the channel, markAwaitingApproval is called with a Date then null, and unknown id returns null", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let decisionPromise: Promise<unknown>;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			decisionPromise = Promise.resolve(
				io.permission!(
					{ options: [{ optionId: "opt-1", kind: "allow_once" }] },
					{ askId: "ask-1", signal: io.signal },
				),
			);
			await decisionPromise;
			return {
				success: true,
				investigationId: "inv-1",
				findings: {},
			};
		});

		const markAwaitingApproval = vi.fn(async () => {});
		const runner = createInProcessRunner({
			markAwaitingApproval,
		} as unknown as RunPorts);
		const running = runner(
			job({ investigationId: "inv-1"}),
			sink(),
		);

		await vi.waitFor(() => {
			expect(markAwaitingApproval).toHaveBeenCalledWith(
				"inv-1",
				expect.any(Date),
			);
		});

		const approve = { kind: "permission", decision: "approve" } as const;
		expect(running.answer?.("unknown-ask", approve)).toBeNull();

		const answerResult = running.answer?.("ask-1", approve);
		expect(answerResult).toEqual({ outcome: "approved" });

		const decision = await decisionPromise!;
		expect(decision).toMatchObject({
			outcome: "approved",
			allow: true,
			optionId: "opt-1",
		});

		await vi.waitFor(() => {
			expect(markAwaitingApproval).toHaveBeenLastCalledWith("inv-1", null);
		});

		const outcome = await running.done;
		expect(outcome).toEqual({ outcome: "succeeded" });
	});

	it("only a sub-agent's refusal queues its reason as the next message; the agent's own run hands it over itself", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let steer: SteerPort | undefined;
		const decisions: Promise<unknown>[] = [];
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			steer = io.steer;
			for (const [askId, sessionId] of [["ask-1"], ["ask-2"], ["ask-3", "child-1"]] as [string, string?][])
				decisions.push(
					Promise.resolve(
						io.permission!(
							{ options: [{ optionId: "no", kind: "reject_once" }], ...(sessionId ? { sessionId } : {}) },
							{ askId, signal: io.signal },
						),
					),
				);
			await Promise.all(decisions);
			return { success: true, investigationId: "inv-1", findings: {} };
		});
		const markAwaitingApproval = vi.fn(async () => {});
		const runner = createInProcessRunner({ markAwaitingApproval } as unknown as RunPorts);
		const running = runner(job({ investigationId: "inv-1"}), sink());
		await vi.waitFor(() => expect(decisions).toHaveLength(3));

		const deny = { kind: "permission", decision: "deny" } as const;
		expect(running.answer?.("ask-1", deny)).toEqual({ outcome: "denied" });
		expect(steer?.next()).toBeNull();
		expect(running.answer?.("ask-2", { ...deny, reason: "use npm" })).toEqual({ outcome: "denied" });
		expect(steer?.next()).toBeNull();
		expect(running.answer?.("ask-3", { ...deny, reason: "use pnpm" })).toEqual({ outcome: "denied", reason: "use pnpm" });
		expect(steer?.next()).toMatchObject({ text: "use pnpm", origin: { kind: "person" } });
		expect(steer?.next()).toBeNull();
		await running.done;
	});

	it("when the job ends the waiting ask resolves stopped", async () => {
		const runInvestigationJob = (await import("./investigation-run.js")).default;
		let decisionPromise: Promise<unknown>;
		let resolveRun!: () => void;
		vi.mocked(runInvestigationJob).mockImplementation(async (_job, _data, io) => {
			decisionPromise = Promise.resolve(
				io.permission!(
					{ options: [{ optionId: "opt-1", kind: "allow_once" }] },
					{ askId: "ask-1", signal: io.signal },
				),
			);
			await new Promise<void>((resolve) => {
				resolveRun = resolve;
			});
			return {
				success: true,
				investigationId: "inv-1",
				findings: {},
			};
		});

		const markAwaitingApproval = vi.fn(async () => {});
		const runner = createInProcessRunner({
			markAwaitingApproval,
		} as unknown as RunPorts);
		const running = runner(
			job({ investigationId: "inv-1"}),
			sink(),
		);

		await vi.waitFor(() => {
			expect(markAwaitingApproval).toHaveBeenCalledWith(
				"inv-1",
				expect.any(Date),
			);
		});

		resolveRun();
		const outcome = await running.done;
		expect(outcome).toEqual({ outcome: "succeeded" });

		const decision = await decisionPromise!;
		expect(decision).toMatchObject({ outcome: "stopped", allow: false });

		await vi.waitFor(() => {
			expect(markAwaitingApproval).toHaveBeenLastCalledWith("inv-1", null);
		});
	});
});
