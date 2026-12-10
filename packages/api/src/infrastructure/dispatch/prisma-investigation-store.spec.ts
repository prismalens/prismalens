// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, InvestigationReport } from "@prismalens/contracts";
import { Logger } from "@prismalens/logger";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateTimelineEntryDto } from "../../modules/timeline/dto/index.js";
import { createPrismaInvestigationStore } from "./prisma-investigation-store.js";
import type { RunPorts } from "./run-ports.js";
import { onFakeTime } from "../../../test/support/fake-time.js";

const INVESTIGATION_ID = "11111111-1111-4111-8111-111111111111";
const INCIDENT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

/** At least the store's flush window, the next tick since the agent.runaway intake fix (#1101). */
const FLUSH_INTERVAL_MS = 1_000;

const REPORT: InvestigationReport = {
	summary: "summary",
	rootCause: null,
	rootCauseCategory: null,
	hypotheses: [],
	ruledOut: [],
	coverage: { queried: [], notQueried: [] },
	nextSteps: [],
};

/** A minimal canonical event — the store only buffers/forwards it. */
function evt(seq: number, branchId = "branch-1"): CanonicalEvent {
	return {
		kind: "agent_step",
		runId: RUN_ID,
		branchId,
		path: [],
		seq,
		ts: new Date("2026-07-05T00:00:00Z").toISOString(),
		text: "",
		toolCalls: [],
	} as CanonicalEvent;
}

function makePorts(
	appendEvents: (id: string, events: CanonicalEvent[]) => Promise<void>,
	overrides: Partial<RunPorts> = {},
): RunPorts {
	return {
		findInvestigation: vi.fn(async () => null),
		updateStatus: vi.fn(async () => true),
		appendEvents,
		clearEvents: vi.fn(async () => {}),
		followUpStatus: vi.fn(async () => {}),
		initLiveTurn: vi.fn(async () => {}),
		settleFollowUp: vi.fn(async () => true),
		lastEventSeq: vi.fn(async () => -1),
		events: vi.fn(async () => []),
		recordHandoff: vi.fn(async () => {}),
		recordSession: vi.fn(async () => {}),
		recordUsage: vi.fn(async () => {}),
		markAwaitingApproval: vi.fn(async () => {}),
		newerRun: vi.fn(async () => null),
		writeResult: vi.fn(async () => true),
		createTimelineEntry: vi.fn(async (_dto: CreateTimelineEntryDto) => {}),
		recordLostEvents: vi.fn(async () => {}),
		agentRuntime: vi.fn(async () => ({ env: {}, note: null })),
		resolveHarness: vi.fn(async () => ({
			selection: { runnable: true as const, harness: "opencode" as const, auto: true },
		})),
		getIncident: vi.fn(async () => null),
		incidentRepos: vi.fn(async () => []),
		snapshotWith: vi.fn(async () => ({
			snap: { path: "/app-data/repos/clone", head: "abc123def456", branch: "main" as const },
			credential: { source: "none" as const, label: "public", via: "none" },
		})),
		resolveConnectors: vi.fn(async () => []),
		contextPack: vi.fn(async () => null),
		...overrides,
	};
}

function makeStore(
	appendEvents: (id: string, events: CanonicalEvent[]) => Promise<void>,
	portOverrides: Partial<RunPorts> = {},
	retryDelaysMs?: readonly number[],
) {
	const ports = makePorts(appendEvents, portOverrides);
	const store = createPrismaInvestigationStore(ports, {
		investigationId: INVESTIGATION_ID,
		incidentId: INCIDENT_ID,
		runId: RUN_ID,
		...(retryDelaysMs && { retryDelaysMs }),
	});
	return { store, ports };
}

/**
 * `InvestigationStore.flush` is optional on the interface (some adapters don't
 * buffer), but `createPrismaInvestigationStore` always provides it. Rather than
 * asserting that away with `!`, verify it as part of the test's arrangement
 * and hand back a narrowed, correctly-typed reference.
 */
function flushOf(store: ReturnType<typeof createPrismaInvestigationStore>) {
	if (!store.flush) {
		throw new Error(
			"createPrismaInvestigationStore's store must provide flush() — got none",
		);
	}
	return store.flush;
}

describe("createPrismaInvestigationStore — batched durable append", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("flushes a full batch as soon as it reaches the size threshold (25)", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		for (let i = 1; i <= 25; i++) {
			await store.append(evt(i));
		}

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.calls[0][1]).toHaveLength(25);
	});

	it("does not flush a partial batch until the size threshold", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		for (let i = 1; i <= 24; i++) {
			await store.append(evt(i));
		}

		expect(appendEvents).not.toHaveBeenCalled();
	});

	it("flushes a partial batch on the timer when the size threshold is not hit", async () => {
		vi.useFakeTimers();
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		await store.append(evt(1));
		await store.append(evt(2));
		await store.append(evt(3));
		expect(appendEvents).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.calls[0][1]).toHaveLength(3);
	});

	it("drains buffered events on finish BEFORE writing the result", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const writeResult = vi.fn(async () => true);
		const { store } = makeStore(appendEvents, { writeResult });

		await store.append(evt(1));
		await store.append(evt(2));
		await store.finish(REPORT);

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.calls[0][1]).toHaveLength(2);
		expect(writeResult).toHaveBeenCalledTimes(1);
		// The terminal flush lands before the status/result write.
		expect(appendEvents.mock.invocationCallOrder[0]).toBeLessThan(
			writeResult.mock.invocationCallOrder[0],
		);
	});

	it("stamps one id per option into the report and onto its row (#811)", async () => {
		const writeResult = vi.fn(async (_id: string, _dto: unknown) => true);
		const { store } = makeStore(vi.fn(async () => {}), { writeResult });
		await store.finish({
			...REPORT,
			nextSteps: [
				{ title: "Roll back", detail: "v1.41", kind: "stop-impact", command: "kubectl rollout undo deploy/api" },
				{ title: "Check pool", detail: "size" },
			],
		});
		const dto = writeResult.mock.calls[0]?.[1] as {
			report: { nextSteps: Array<{ id?: string; command?: string }> };
			recommendations: Array<{ id?: string; title: string }>;
		};
		const ids = dto.report.nextSteps.map((s) => s.id);
		expect(ids.every((id) => typeof id === "string")).toBe(true);
		expect(new Set(ids).size).toBe(2);
		expect(dto.recommendations.map((r) => r.id)).toEqual(ids);
		expect(dto.report.nextSteps[0]?.command).toBe("kubectl rollout undo deploy/api");
	});

	it("drains buffered events on fail BEFORE writing the failed status", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const updateStatus = vi.fn(async () => true);
		const createTimelineEntry = vi.fn(async () => {});
		const { store } = makeStore(appendEvents, { updateStatus, createTimelineEntry });

		await store.append(evt(1));
		await store.fail("boom");

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(updateStatus).toHaveBeenCalledWith(
			INVESTIGATION_ID,
			expect.objectContaining({ status: "failed", error: "boom" }),
		);
		expect(createTimelineEntry).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.invocationCallOrder[0]).toBeLessThan(
			updateStatus.mock.invocationCallOrder[0],
		);
	});

	it("flush() drains the buffered tail synchronously (the conductor's cancelled path)", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		await store.append(evt(1));
		await store.append(evt(2));
		// No size/timer trigger yet — the tail is still buffered.
		expect(appendEvents).not.toHaveBeenCalled();

		await flushOf(store)();

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.calls[0][1]).toHaveLength(2);
	});

	it("flush() cannot double-send: a pending timer flush and flush() drain the buffer once", async () => {
		vi.useFakeTimers();
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		await store.append(evt(1));
		// flush() takes the whole buffer and cancels the pending timer; the later timer
		// fire finds an empty buffer and is a no-op.
		await flushOf(store)();
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(appendEvents.mock.calls[0][1]).toHaveLength(1);
	});

	it("flush() on an empty buffer is a no-op", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const { store } = makeStore(appendEvents);

		await flushOf(store)();

		expect(appendEvents).not.toHaveBeenCalled();
	});

	it("never throws when a flush fails — it logs, drops, and counts the batch", async () => {
		const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const appendEvents = vi.fn(async () => {
			throw new Error("network down");
		});
		const writeResult = vi.fn(async () => true);
		// The end-of-run retries wait on real time; this test is about not throwing.
		const { store } = makeStore(appendEvents, { writeResult }, [0, 0, 0]);

		// A size-triggered flush whose append rejects must not throw out of append.
		for (let i = 1; i <= 25; i++) {
			await expect(store.append(evt(i))).resolves.toBeUndefined();
		}
		expect(appendEvents).toHaveBeenCalledTimes(1);

		// The run still completes: finish resolves and still writes the result.
		await expect(onFakeTime(store.finish(REPORT))).resolves.toBeUndefined();
		expect(writeResult).toHaveBeenCalledTimes(1);

		// The drop was logged with a count (per-flush + the terminal total).
		expect(warnSpy).toHaveBeenCalled();
		const logged = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
		expect(logged).toMatch(/dropped 25 event\(s\)/);

		warnSpy.mockRestore();
	});
});

describe("createPrismaInvestigationStore — lifecycle writes", () => {
	it("create() writes running status and started timeline through RunPorts", async () => {
		const updateStatus = vi.fn(async () => true);
		const createTimelineEntry = vi.fn(async () => {});
		const { store } = makeStore(vi.fn(async () => {}), {
			updateStatus,
			createTimelineEntry,
		});

		await store.create();

		expect(updateStatus).toHaveBeenCalledWith(INVESTIGATION_ID, {
			status: "running",
			harnessThreadId: RUN_ID,
		});
		expect(createTimelineEntry).toHaveBeenCalledWith({
			incidentId: INCIDENT_ID,
			type: "investigation_started",
			title: "Agent started",
			description: "The agent is reading the incident.",
			source: "ai_worker",
			metadata: { investigationId: INVESTIGATION_ID },
		});
	});

	it.each([
		["Claude", "You've hit your session limit · resets 6:10am (Europe/London)"],
		["Codex", "You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 6:10 AM."],
	])("a %s usage-limit error ends the run limited, not just failed", async (_agent, error) => {
		const updateStatus = vi.fn(async () => true);
		const { store } = makeStore(vi.fn(async () => {}), { updateStatus, createTimelineEntry: vi.fn(async () => {}) });

		await store.fail(error);

		expect(updateStatus).toHaveBeenCalledWith(INVESTIGATION_ID, { status: "failed", error, endReason: "limited" });
	});

	it("fail() writes failed status and failure timeline through RunPorts", async () => {
		const updateStatus = vi.fn(async () => true);
		const createTimelineEntry = vi.fn(async () => {});
		const { store } = makeStore(vi.fn(async () => {}), {
			updateStatus,
			createTimelineEntry,
		});

		await store.fail("disk full");

		expect(updateStatus).toHaveBeenCalledWith(INVESTIGATION_ID, {
			status: "failed",
			error: "disk full",
		});
		expect(createTimelineEntry).toHaveBeenCalledWith({
			incidentId: INCIDENT_ID,
			type: "investigation_completed",
			title: "Investigation failed",
			description: "disk full",
			source: "ai_worker",
			metadata: { investigationId: INVESTIGATION_ID, error: "disk full" },
		});
	});
});

describe("createPrismaInvestigationStore — a follow-up (#747)", () => {
	it("goes live as resumed and writes nothing when it ends", async () => {
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {});
		const ports = makePorts(appendEvents);
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			resume: { note: "Continuing the same OpenCode session in a fresh workspace pinned to 1a2b3c4." },
		});

		await store.create();
		await store.append(evt(1));
		await store.fail("boom");

		expect(ports.followUpStatus).toHaveBeenCalledWith(INVESTIGATION_ID, { status: "running" });
		expect(ports.createTimelineEntry).toHaveBeenCalledTimes(1);
		expect(ports.createTimelineEntry).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Investigation resumed",
				description: "Continuing the same OpenCode session in a fresh workspace pinned to 1a2b3c4.",
			}),
		);
		expect(appendEvents).toHaveBeenCalledTimes(1);
		expect(ports.updateStatus).not.toHaveBeenCalled();
		expect(ports.writeResult).not.toHaveBeenCalled();
	});
});

describe("createPrismaInvestigationStore — a follow-up's rebuilt workspace (#810)", () => {
	const make = () => {
		const ports = makePorts(vi.fn(async () => {}));
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			workspace: '{"cwd":"/w","repos":[]}',
			resume: { note: "Continuing." },
		});
		return { ports, store };
	};
	const message = (delivered: boolean): CanonicalEvent => ({
		kind: "operator_message",
		runId: RUN_ID,
		branchId: "branch-1",
		path: [],
		ts: "2026-10-11T00:00:00.000Z",
		seq: 1,
		text: "why?",
		mode: "queue",
		delivered,
	});

	it("an undelivered follow-up never writes the rebuilt workspace, so the put-back row keeps the first run's", async () => {
		const { ports, store } = make();
		await store.create();
		await store.append(message(false));
		await store.fail("clone refused");
		expect(vi.mocked(ports.followUpStatus).mock.calls).toEqual([[INVESTIGATION_ID, { status: "running" }]]);
	});

	it("writes the rebuilt workspace once, when the message reaches the agent", async () => {
		const { ports, store } = make();
		await store.create();
		await store.append(message(true));
		await store.append({ ...message(true), seq: 2 });
		expect(vi.mocked(ports.followUpStatus).mock.calls).toEqual([
			[INVESTIGATION_ID, { status: "running" }],
			[INVESTIGATION_ID, { workspace: '{"cwd":"/w","repos":[]}' }],
		]);
		expect(store.delivered()).toBe(true);
	});
});

describe("createPrismaInvestigationStore — a chat run (#673)", () => {
	it("says Chat started, and finish(null) completes the row with no report", async () => {
		const ports = makePorts(vi.fn(async () => {}));
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			chat: true,
		});

		await store.create();
		await store.finish(null);

		expect(ports.createTimelineEntry).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Chat started" }),
		);
		expect(ports.writeResult).toHaveBeenCalledWith(INVESTIGATION_ID, {
			status: "completed",
			incidentId: INCIDENT_ID,
		});
		expect(ports.updateStatus).not.toHaveBeenCalledWith(
			INVESTIGATION_ID,
			expect.objectContaining({ status: "failed" }),
		);
	});
});

describe("claim initialises liveTurn from each legacy payload form (#673 w59, T13, OBJ-021)", () => {
	it.each([
		["a chat", { chat: true }, "answer", "Chat started"],
		["an Ask with no kind", { resume: { note: "n" } }, "answer", "Investigation resumed"],
		["an Ask on a chat", { chat: true, resume: { note: "n" } }, "answer", "Chat resumed"],
		["a continue", { resume: { note: "n", continuing: true } }, "report", "Investigation resumed"],
		["a first investigation", {}, "report", "Agent started"],
	] as const)("%s owes %s", async (_name, params, turn, title) => {
		const ports = makePorts(vi.fn(async () => {}));
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			...params,
		});

		await store.create();

		expect(ports.initLiveTurn).toHaveBeenCalledWith(INVESTIGATION_ID, turn);
		expect(ports.createTimelineEntry).toHaveBeenCalledWith(expect.objectContaining({ title }));
	});

	it("a refused fail leaves the end to the run: no timeline entry, and refused() says so", async () => {
		const ports = makePorts(vi.fn(async () => {}), { updateStatus: vi.fn(async () => false) });
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
		});

		await store.fail("boom");

		expect(store.refused()).toBe(true);
		expect(ports.createTimelineEntry).not.toHaveBeenCalled();
	});

	it("An appendEvents that fails once and then succeeds resends the failed batch in the next flush, and recordLostEvents is never called", async () => {
		let attempts = 0;
		const appendEvents = vi.fn(async (_id: string, _events: CanonicalEvent[]) => {
			attempts++;
			if (attempts === 1) {
				throw new Error("transient failure");
			}
		});
		const ports = makePorts(appendEvents);
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			retryDelaysMs: [0, 0, 0],
		});

		await store.append(evt(1));
		// flush() triggers attempt 1 which fails and retains evt(1)
		await flushOf(store)();
		expect(appendEvents).toHaveBeenCalledTimes(1);

		// Second event appended and flushed -> both events resent in next flush
		await store.append(evt(2));
		await flushOf(store)();

		expect(appendEvents).toHaveBeenCalledTimes(2);
		expect(appendEvents.mock.calls[1][1]).toEqual([evt(1), evt(2)]);

		await store.finish(REPORT);
		expect(ports.recordLostEvents).not.toHaveBeenCalled();
	});

	it("An appendEvents that always fails calls recordLostEvents(investigationId, <count of events>) once at finish", async () => {
		const appendEvents = vi.fn(async () => {
			throw new Error("persistent database error");
		});
		const ports = makePorts(appendEvents);
		const store = createPrismaInvestigationStore(ports, {
			investigationId: INVESTIGATION_ID,
			incidentId: INCIDENT_ID,
			runId: RUN_ID,
			retryDelaysMs: [0, 0, 0],
		});

		await store.append(evt(1));
		await store.append(evt(2));
		await onFakeTime(store.finish(REPORT));

		expect(ports.recordLostEvents).toHaveBeenCalledTimes(1);
		expect(ports.recordLostEvents).toHaveBeenCalledWith(INVESTIGATION_ID, 2);
	});
});

describe("a thrown status write is not a refusal (#1334)", () => {
	it("fail() rejects with the write's own error and refused() stays false", async () => {
		const writeError = new Error("database is locked");
		const updateStatus = vi.fn(async () => {
			throw writeError;
		});
		const { store } = makeStore(vi.fn(async () => {}), { updateStatus });

		const outcome = await store.fail("the run broke").then(
			() => null,
			(e: unknown) => e,
		);

		expect(outcome).toBe(writeError);
		expect(updateStatus).toHaveBeenCalledTimes(1);
		expect(store.refused()).toBe(false);
	});
});
