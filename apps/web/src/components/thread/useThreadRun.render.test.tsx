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
	send: vi.fn(),
	cancel: vi.fn(),
	stopRequestedAt: null as string | null,
	rootRequestId: undefined as string | undefined,
	/** Succeeded mutations by key, as useMutationState reads them. */
	succeeded: {} as Record<string, number[]>,
	line: undefined as
		| { messages: never[]; paused: null; retrySends?: string }
		| undefined,
}));

vi.mock("@/lib/api/hooks/use-thread-line", () => ({
	useThreadLine: () => ({ data: h.line }),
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
			stopRequestedAt: h.stopRequestedAt,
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
	useThreadEventsHistory: () => ({
		data: h.history,
		isLoading: h.isLoading,
		isError: h.isError,
		catchUp: h.catchUp,
	}),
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

let captured: ReturnType<typeof useThreadRun> | undefined;
function Capture() {
	captured = useThreadRun("inv");
	return null;
}

describe("useThreadRun: what Retry sends", () => {
	it.each(["unread", "waiting", undefined])(
		"hands on what the thread's line says: %s",
		async (sends) => {
			const root = createRoot(document.createElement("div"));
			h.line = { messages: [], paused: null, retrySends: sends };
			await act(async () => root.render(<Capture />));

			expect(captured?.retrySends).toBe(sends);
			await act(async () => root.unmount());
			h.line = undefined;
		},
	);
});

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
		let taken: unknown;
		await act(async () => {
			taken = await captured?.sendMessage("carry on", "queue");
		});
		expect(taken).toBe("queued");
		expect(captured?.queued.map((m) => m.text)).toEqual(["carry on"]);
		await act(async () => root.unmount());
	});

	it("answers true when the API took it, and false when a 409 without a reason refused it", async () => {
		const root = createRoot(document.createElement("div"));
		await act(async () => root.render(<Capture />));
		const sent = async () => {
			let taken: unknown;
			await act(async () => {
				taken = await captured?.sendMessage("carry on", "queue");
			});
			return taken;
		};
		h.send.mockResolvedValueOnce({ state: "queued", messageId: "m1" });
		expect(await sent()).toBe("queued");
		h.send.mockRejectedValueOnce(new ORPCError("CONFLICT"));
		expect(await sent()).toBe(false);
		await act(async () => root.unmount());
	});

	it("puts `retry` in the request only for a Retry", async () => {
		const root = createRoot(document.createElement("div"));
		h.status = "running";
		await act(async () => root.render(<Capture />));
		h.send.mockReset();
		h.send.mockResolvedValue({ state: "sent", messageId: "m1" });

		await act(async () => {
			await captured?.sendMessage("Try that again.", "queue", { retry: true });
			await captured?.sendMessage("carry on", "queue");
		});

		expect(h.send.mock.calls.map((c) => [c[0].mode, c[0].retry])).toEqual([
			["queue", true],
			["queue", undefined],
		]);
		await act(async () => root.unmount());
	});

	it("sends the same words again under the same id after a failed send, and other words under a new one", async () => {
		const root = createRoot(document.createElement("div"));
		h.status = "running";
		await act(async () => root.render(<Capture />));
		h.send.mockReset();
		h.send.mockRejectedValueOnce(new Error("offline"));
		h.send.mockRejectedValueOnce(new Error("offline"));
		h.send.mockResolvedValue({ state: "queued", messageId: "m1" });
		const press = (text: string) =>
			act(async () => {
				await captured?.sendMessage(text, "queue").catch(() => {});
			});

		await press("carry on");
		await press("carry on");
		await press("and lint");

		const [first, again, other] = h.send.mock.calls.map((c) => c[0].messageId);
		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		expect(again).toBe(first);
		expect(other).toMatch(/^[0-9a-f-]{36}$/);
		expect(other).not.toBe(first);
		await act(async () => root.unmount());
	});
});

describe("useThreadRun: what the page lists and says around a turn", () => {
	const mount = async (status: string) => {
		const root = createRoot(document.createElement("div"));
		h.status = status;
		h.history = [];
		h.send.mockReset();
		await act(async () => root.render(<Capture />));
		const at = async (next: string) => {
			h.status = next;
			await act(async () => root.render(<Capture />));
		};
		return { at, done: () => act(async () => root.unmount()) };
	};
	const listed = () => captured?.queued.map((m) => m.text);

	it("does not say Stopping, nor hold Stop off, on the turn after a Stop", async () => {
		h.cancel.mockReset();
		// The server's answer, and each read after it, carry when the Stop was asked for.
		h.cancel.mockImplementation((_input, o) => {
			h.stopRequestedAt = "2026-12-01T10:00:00.000Z";
			o?.onSuccess?.({ stopRequestedAt: h.stopRequestedAt });
		});
		const page = await mount("running");
		await act(async () => captured?.stop());
		await page.at("running");
		expect(captured?.stopRequested).toBe(true);
		// The turn ends, and a new one has no Stop asked of it.
		h.stopRequestedAt = null;
		await page.at("cancelled");
		// Continue starts a turn from the line.
		await page.at("running");

		expect([captured?.stopRequested, captured?.state]).toEqual([
			false,
			expect.not.stringMatching(/stop/i),
		]);
		await page.done();
	});

	it("Stop names the message on screen, and the next one does not read as stopping while it is unanswered", async () => {
		h.cancel.mockReset();
		h.rootRequestId = "first";
		const page = await mount("running");
		await act(async () => captured?.stop());
		expect(h.cancel.mock.calls.map(([input]) => input)).toEqual([
			{ id: "inv", rootRequestId: "first" },
		]);
		expect(captured?.stopRequested).toBe(true);

		h.rootRequestId = "second";
		await page.at("running");
		expect(captured?.stopRequested).toBe(false);

		h.rootRequestId = undefined;
		await page.done();
	});

	it("never lists a message sent to an idle thread while its turn starts", async () => {
		const page = await mount("completed");
		let answer: (v: unknown) => void = () => {};
		h.send.mockImplementation(
			() => new Promise((resolve) => (answer = resolve)),
		);
		let sent: Promise<unknown> | undefined;
		await act(async () => {
			sent = captured?.sendMessage("carry on", "queue");
		});
		expect(listed()).toEqual([]);
		// The thread reads running before the send is answered.
		await page.at("running");
		expect(listed()).toEqual([]);

		await act(async () => {
			answer({ state: "resumed", messageId: "m1" });
			await sent;
		});
		expect(listed()).toEqual([]);
		await page.done();
	});

	it("lists a message the server answers `queued`", async () => {
		const page = await mount("running");
		h.send.mockResolvedValue({ state: "queued", messageId: "m1" });

		await act(async () => {
			await captured?.sendMessage("and lint", "queue");
		});

		expect(listed()).toEqual(["and lint"]);
		await page.done();
	});
});
