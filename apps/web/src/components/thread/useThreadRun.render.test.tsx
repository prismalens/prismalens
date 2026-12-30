// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { getErrorMessage } from "@/lib/get-error-message";
import { useThreadRun } from "./useThreadRun";

const h = vi.hoisted(() => ({
	status: "running",
	history: undefined as unknown[] | undefined,
	isLoading: false,
	isError: false,
	catchUp: vi.fn(async () => {}),
	/** How often the hook asks for the history to be read on, now. */
	pollMs: false as number | false,
	send: vi.fn(),
	cancel: vi.fn(),
	rootRequestId: undefined as string | undefined,
	/** Succeeded mutations by key, as useMutationState reads them. */
	succeeded: {} as Record<string, number[]>,
}));

vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	useMutationState: (o: { filters: { mutationKey: string[] } }) =>
		h.succeeded[o.filters.mutationKey[0] ?? ""] ?? [],
	useQuery: () => ({
		data: {
			id: "inv",
			status: h.status,
			workspace: null,
			rootRequestId: h.rootRequestId,
		},
		isLoading: false,
		isRefetching: false,
		refetch: vi.fn(),
	}),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		threadRuns: {
			get: { queryOptions: () => ({}) },
			getStatus: { queryOptions: () => ({}) },
			// The hook reads answered asks to catch the page up after one (#1101).
			answerAsk: { mutationKey: () => ["answerAsk"] },
		},
		threads: {
			rewindUndo: { mutationKey: () => ["rewindUndo"] },
			rewindRestore: { mutationKey: () => ["rewindRestore"] },
		},
	},
}));
vi.mock("@/lib/api/hooks/use-thread-events", () => ({
	useThreadEventsHistory: (_id: string, o: { pollMs: number | false }) => {
		h.pollMs = o.pollMs;
		return {
			data: h.history,
			isLoading: h.isLoading,
			isError: h.isError,
			catchUp: h.catchUp,
		};
	},
}));
vi.mock("@/lib/api/hooks/use-thread-stream", () => ({
	useThreadStream: () => ({
		status: "error",
		events: [],
		latestText: null,
	}),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	threadRunKeys: { detail: () => [], lists: () => [] },
	useCancelThread: () => ({ mutate: h.cancel, isPending: false }),
	useSendThreadMessage: () => ({
		mutateAsync: h.send,
		isPending: false,
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
	useThreadRun("inv");
	return null;
}

type Opts = Parameters<ReturnType<typeof useThreadRun>["sendMessage"]>[2];
let captured: ReturnType<typeof useThreadRun> | undefined;
function Capture() {
	captured = useThreadRun("inv");
	return null;
}

describe("useThreadRun: a run that ends with its stream down", () => {
	it("reads the rest of the record once when the run turns terminal", async () => {
		const root = createRoot(document.createElement("div"));
		h.history = [];
		await act(async () => root.render(<Probe />));
		h.catchUp.mockClear();

		h.status = "completed";
		await act(async () => root.render(<Probe />));

		expect(h.catchUp).toHaveBeenCalledTimes(1);
		await act(async () => root.unmount());
	});

	it("waits for the history to load, then reads once", async () => {
		const root = createRoot(document.createElement("div"));
		h.status = "running";
		h.history = undefined;
		await act(async () => root.render(<Probe />));
		h.catchUp.mockClear();

		h.status = "completed";
		await act(async () => root.render(<Probe />));
		expect(h.catchUp).not.toHaveBeenCalled();

		h.history = [];
		await act(async () => root.render(<Probe />));
		expect(h.catchUp).toHaveBeenCalledTimes(1);
		await act(async () => root.unmount());
	});

	it("reads again after a failed read until one succeeds", async () => {
		vi.useFakeTimers();
		const root = createRoot(document.createElement("div"));
		h.status = "running";
		h.history = [];
		await act(async () => root.render(<Probe />));
		h.catchUp.mockReset();
		h.catchUp.mockRejectedValueOnce(new Error("offline")).mockResolvedValue();

		h.status = "completed";
		await act(async () => root.render(<Probe />));
		expect(h.catchUp).toHaveBeenCalledTimes(1);

		await act(async () => vi.advanceTimersByTime(3000));
		expect(h.catchUp).toHaveBeenCalledTimes(2);

		await act(async () => vi.advanceTimersByTime(10000));
		expect(h.catchUp).toHaveBeenCalledTimes(2);
		await act(async () => root.unmount());
		vi.useRealTimers();
	});

	it("exposes eventsLoading and eventsError from history (#848)", async () => {
		const root = createRoot(document.createElement("div"));
		h.isLoading = true;
		h.isError = false;
		await act(async () => root.render(<Capture />));
		expect(captured?.eventsLoading).toBe(true);
		expect(captured?.eventsError).toBe(false);

		h.isLoading = false;
		h.isError = true;
		await act(async () => root.render(<Capture />));
		expect(captured?.eventsLoading).toBe(false);
		expect(captured?.eventsError).toBe(true);
		await act(async () => root.unmount());
	});
});

describe("useThreadRun: an ended thread's own rows (#1193)", () => {
	const KIND: Record<string, string> = {
		answerAsk: "permission_answer",
		rewindUndo: "rewind_undone",
		rewindRestore: "rewind_restored",
	};
	const row = (key: string) => ({
		kind: KIND[key],
		runId: "inv",
		branchId: "rewinds",
		path: [],
		seq: 9,
		ts: "2026-11-26T05:00:00.000Z",
	});
	it.each(["answerAsk", "rewindUndo", "rewindRestore"])(
		"exposes the row the record holds once %s succeeds, since no stream carries it",
		async (key) => {
			const root = createRoot(document.createElement("div"));
			h.status = "completed";
			h.history = [];
			h.succeeded = {};
			await act(async () => root.render(<Capture />));
			h.catchUp.mockReset();
			// The catch-up reads the record: the server's row lands in the history.
			h.catchUp.mockImplementation(async () => {
				h.history = [row(key)];
			});

			h.succeeded = { [key]: [1] };
			await act(async () => root.render(<Capture />));
			await act(async () => root.render(<Capture />));

			expect(captured?.events).toEqual([row(key)]);
			h.succeeded = {};
			h.catchUp.mockReset();
			h.catchUp.mockResolvedValue();
			await act(async () => root.unmount());
		},
	);
});

describe("useThreadRun: sending a message", () => {
	const step = (n: number) => ({
		kind: "agent_step",
		runId: "inv",
		branchId: "main",
		path: [],
		seq: n,
		ts: "2026-11-26T05:00:00.000Z",
		text: `step ${n}`,
		toolCalls: [],
	});
	it("hands back the API's own sentence when a 409 carries one, keeps no second copy of the words, and the next send goes through", async () => {
		const root = createRoot(document.createElement("div"));
		h.status = "running";
		await act(async () => root.render(<Capture />));
		const why =
			"PrismaLens can't tell whether Claude from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. Send again to go ahead.";
		let refused: unknown;
		h.send.mockRejectedValueOnce(
			new ORPCError("CONFLICT", { status: 409, message: why }),
		);
		await act(async () => {
			refused = await captured
				?.sendMessage("carry on", "queue")
				.catch((e: unknown) => e);
		});
		expect(getErrorMessage(refused)).toBe(why);
		expect(captured?.queued).toEqual([]);

		h.send.mockResolvedValueOnce({ state: "queued", messageId: "m1" });
		let taken: boolean | undefined;
		await act(async () => {
			taken = await captured?.sendMessage("carry on", "queue");
		});
		expect(taken).toBe(true);
		expect(captured?.queued.map((m) => m.text)).toEqual(["carry on"]);
		await act(async () => root.unmount());
	});

	it.each([
		["before the send was answered: it reads on no further", 7, false],
		["not yet: it reads on every two seconds", 5, 2000],
	])(
		"a finished run's follow-up whose events landed %s",
		async (_, seq, pollMs) => {
			const root = createRoot(document.createElement("div"));
			h.status = "completed";
			h.history = [step(5)];
			await act(async () => root.render(<Capture />));
			let answer = (_: { state: string; messageId: string }) => {};
			h.send.mockReturnValueOnce(
				new Promise((done) => {
					answer = done;
				}),
			);
			let sent: Promise<boolean> | undefined;
			await act(async () => {
				sent = captured?.sendMessage("and the replica?", "queue");
			});
			h.history = seq === 5 ? [step(5)] : [step(5), step(seq)];
			await act(async () => root.render(<Capture />));
			await act(async () => answer({ state: "resumed", messageId: "m1" }));
			expect(await sent).toBe(true);
			expect(h.pollMs).toBe(pollMs);
			await act(async () => root.unmount());
			h.history = undefined;
			h.status = "running";
		},
	);

	it("answers true when the API took it, and false when a 409 without a reason refused it", async () => {
		const root = createRoot(document.createElement("div"));
		await act(async () => root.render(<Capture />));
		const sent = async () => {
			let taken: boolean | undefined;
			await act(async () => {
				taken = await captured?.sendMessage("carry on", "queue");
			});
			return taken;
		};
		h.send.mockResolvedValueOnce({ state: "queued", messageId: "m1" });
		expect(await sent()).toBe(true);
		h.send.mockRejectedValueOnce(new ORPCError("CONFLICT"));
		expect(await sent()).toBe(false);
		await act(async () => root.unmount());
	});

	/** The events the page held after each press. */
	let seen: unknown[][] = [];
	const sendsOf = async (
		answers: (Error | { state: string })[],
		presses: [text: string, opts?: Opts][],
	) => {
		const root = createRoot(document.createElement("div"));
		h.status = "completed";
		await act(async () => root.render(<Capture />));
		h.send.mockReset();
		// The catch-up reads the record: the lost send's row lands in the history.
		h.history = [];
		h.catchUp.mockReset();
		h.catchUp.mockImplementation(async () => {
			h.history = [step(5)];
		});
		seen = [];
		for (const a of answers) {
			if (a instanceof Error) h.send.mockRejectedValueOnce(a);
			else h.send.mockResolvedValueOnce({ messageId: "m1", ...a });
		}
		for (const [text, opts] of presses) {
			await act(async () => {
				await captured?.sendMessage(text, "queue", opts).catch(() => {});
			});
			await act(async () => root.render(<Capture />));
			seen.push(captured?.events ?? []);
		}
		await act(async () => root.unmount());
		h.catchUp.mockReset();
		h.catchUp.mockResolvedValue();
		h.history = undefined;
		h.status = "running";
		return h.send.mock.calls.map((c) => c[0].messageId);
	};
	const file = (id: string) => ({
		id,
		name: "log.txt",
		mimeType: "text/plain",
		size: 9,
	});

	it.each([
		["no connection", new TypeError("Failed to fetch")],
		["a gateway error", new ORPCError("BAD_GATEWAY", { status: 502 })],
	])(
		"after a lost answer (%s) the same words and file go under the same id and the record is read, and later words under a new one",
		async (_, lost) => {
			const [first, again, later] = await sendsOf(
				[lost, { state: "sent" }, { state: "queued" }],
				[
					["carry on", { attachments: [file("a1")], fields: { draftRev: 1 } }],
					["carry on", { attachments: [file("a2")], fields: { draftRev: 2 } }],
					["carry on", { attachments: [file("a3")] }],
				],
			);
			expect(first).toMatch(/^[0-9a-f-]{36}$/);
			expect(again).toBe(first);
			expect(later).toMatch(/^[0-9a-f-]{36}$/);
			expect(later).not.toBe(first);
			expect(seen).toEqual([[], [step(5)], [step(5)]]);
		},
	);

	it("Stop names the message on screen, and the next one does not read as stopping while it is unanswered", async () => {
		h.cancel.mockReset();
		h.rootRequestId = "first";
		h.status = "running";
		const page = createRoot(document.createElement("div"));
		await act(async () => page.render(<Capture />));
		await act(async () => captured?.stop());
		expect(h.cancel.mock.calls.map(([input]) => input)).toEqual([
			{ id: "inv", rootRequestId: "first" },
		]);
		expect(captured?.stopRequested).toBe(true);

		h.rootRequestId = "second";
		await act(async () => page.render(<Capture />));
		expect(captured?.stopRequested).toBe(false);

		h.rootRequestId = undefined;
		await act(async () => page.unmount());
	});

	describe("Stop pressed while the events show a message the thread's record does not name yet", () => {
		const said = (messageId: string, seq: number) => ({
			kind: "operator_message",
			runId: "inv",
			branchId: "main",
			path: [],
			seq,
			ts: "2026-11-26T05:00:00.000Z",
			text: messageId,
			mode: "now",
			delivered: true,
			messageId,
		});
		const over = (disposition: string) =>
			new ORPCError("CONFLICT", {
				status: 409,
				message: "That message has already finished.",
				data: { disposition },
			});
		/** One press, its requests answered in turn; `null` is a success. */
		const press = async (events: unknown[], answers: (Error | null)[]) => {
			h.cancel.mockReset();
			h.rootRequestId = "first";
			h.status = "running";
			h.history = events;
			const page = createRoot(document.createElement("div"));
			await act(async () => page.render(<Capture />));
			const told = { onSuccess: vi.fn(), onError: vi.fn() };
			await act(async () => captured?.stop(told));
			for (const [n, answer] of answers.entries())
				await act(async () => {
					const on = h.cancel.mock.calls[n]?.[1];
					if (answer) on.onError(answer);
					else on.onSuccess();
				});
			const asked = h.cancel.mock.calls.map(([i]) => i.rootRequestId);
			h.rootRequestId = undefined;
			h.history = undefined;
			await act(async () => page.unmount());
			return { asked, ...told };
		};

		it("is asked again for that message, and says nothing of the refusal", async () => {
			const r = await press(
				[said("first", 1), said("second", 2)],
				[over("superseded"), null],
			);
			expect(r.asked).toEqual(["first", "second"]);
			expect(r.onSuccess).toHaveBeenCalledTimes(1);
			expect(r.onError).not.toHaveBeenCalled();
		});

		it("is asked once more only, then says why it was refused", async () => {
			const last = over("superseded");
			const r = await press(
				[said("first", 1), said("second", 2)],
				[over("superseded"), last],
			);
			expect(r.asked).toEqual(["first", "second"]);
			expect(r.onError.mock.calls).toEqual([[last]]);
		});

		it.each([
			["the page showed no later message", [said("first", 1)], "superseded"],
			[
				"the thread has ended",
				[said("first", 1), said("second", 2)],
				"settled",
			],
		])("is not asked again when %s", async (_, events, disposition) => {
			const refusal = over(disposition);
			const r = await press(events, [refusal]);
			expect(r.asked).toEqual(["first"]);
			expect(r.onError.mock.calls).toEqual([[refusal]]);
		});
	});

	it("the same words said anew after a lost answer go under a new id", async () => {
		const ids = await sendsOf(
			[new TypeError("Failed to fetch"), { state: "queued" }],
			[["carry on"], ["carry on", { anew: true }]],
		);
		expect(new Set(ids).size).toBe(2);
	});

	it("other words after a lost answer, and the same words after a refusal, go under a new id", async () => {
		const other = await sendsOf(
			[new TypeError("Failed to fetch"), { state: "queued" }],
			[["carry on"], ["and lint"]],
		);
		expect(new Set(other).size).toBe(2);
		const refused = await sendsOf(
			[
				new ORPCError("CONFLICT", { status: 409, message: "It was removed." }),
				{ state: "queued" },
			],
			[["carry on"], ["carry on"]],
		);
		expect(new Set(refused).size).toBe(2);
	});
});
