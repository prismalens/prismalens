// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The list beside the box, fed by the thread's stored line. */
import type { ThreadLine } from "@prismalens/contracts";
import { act } from "react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import { lineMessages } from "@/lib/investigation-events";
import { loadThreadSchemas } from "@/lib/thread-schemas-load";
import { type ApiMap, renderHookWithApp, renderWithApp } from "@/test/render";
import { RunDock } from "./RunDock";
import { useInvestigationRun } from "./useInvestigationRun";

/** A stream that never says anything: the run stays as its row has it. */
class QuietEventSource {
	static readonly CLOSED = 2;
	readyState = 0;
	addEventListener() {}
	removeEventListener() {}
	close() {}
}

const ID = "aaaaaaaa-0000-4000-8000-000000000101";
const FIRST = "bbbbbbbb-0000-4000-8000-000000000001";
const SECOND = "bbbbbbbb-0000-4000-8000-000000000002";

const stored = (
	messageId: string,
	text: string,
	over: Partial<ThreadLine["messages"][number]> = {},
): ThreadLine["messages"][number] => ({
	messageId,
	text,
	label: null,
	origin: { kind: "person" },
	at: "2026-12-20T00:00:00.000Z",
	how: "after",
	nowBy: null,
	attachments: [],
	quotes: [],
	references: [],
	editId: null,
	editedAt: null,
	why: { code: "behind", text: "Behind 1 other" },
	can: ["edit", "take_back", "send_now"],
	...over,
});

let line: ThreadLine;
let status: string;
let sentNow: unknown[];
const RealEventSource = globalThis.EventSource;
const index = {
	gen: 0,
	revision: 0,
	total: 0,
	lost: 0,
	turns: [],
	entries: [],
};

/** The routes the page reads, over its real client. */
const api = (): ApiMap => ({
	"investigations.get": () => ({ id: ID, status, workspace: null }),
	"investigations.getStatus": {},
	"investigations.windowIndex": index,
	"investigations.openWindow": {
		gen: 0,
		revision: 0,
		index,
		page: {
			gen: 0,
			revision: 0,
			lo: null,
			hi: null,
			hasBefore: false,
			hasAfter: false,
			items: [],
			context: {
				stepsBefore: 0,
				endsBefore: 0,
				operatorsBefore: 0,
				agentBefore: false,
			},
			folded: [],
			target: null,
		},
		state: { openAsks: [], queue: [] },
		landing: null,
	},
	"investigations.line": () => line,
	"investigations.message": { messageId: FIRST, state: "queued" },
	"investigations.sendMessageNow": (req) => {
		sentNow.push(req.params);
		return { state: "next" };
	},
});

beforeAll(async () => {
	await loadThreadSchemas();
});

beforeEach(() => {
	globalThis.EventSource = QuietEventSource as unknown as typeof EventSource;
	line = { paused: null, messages: [] };
	status = "running";
	sentNow = [];
});

afterEach(() => {
	globalThis.EventSource = RealEventSource;
});

const texts = (queued: readonly { text: string }[]) =>
	queued.map((m) => m.text);

describe("the thread's stored line", () => {
	it("is listed after the run ended", async () => {
		status = "completed";
		line = {
			paused: null,
			messages: [stored(FIRST, "first"), stored(SECOND, "second")],
		};

		const { result } = await renderHookWithApp(
			() => useInvestigationRun(ID, { windowed: {} }),
			{ api: api() },
		);
		await vi.waitFor(() => expect(result.current.ended).toBe(true));
		await vi.waitFor(() =>
			expect(texts(result.current.queued)).toEqual(["first", "second"]),
		);
	});

	it("lists a message once when it was just sent and is then stored", async () => {
		const { result, queryClient } = await renderHookWithApp(
			() => useInvestigationRun(ID, { windowed: {} }),
			{ api: api() },
		);
		await vi.waitFor(() => expect(result.current.isActive).toBe(true));
		await act(async () => {
			await result.current.sendMessage("first", "queue");
		});
		expect(texts(result.current.queued)).toEqual(["first"]);

		line = { paused: null, messages: [stored(FIRST, "first")] };
		await act(async () => {
			await queryClient.invalidateQueries({
				queryKey: orpc.investigations.line.key(),
			});
		});

		await vi.waitFor(() =>
			expect(result.current.queued.map((m) => m.why)).toEqual([
				"Behind 1 other",
			]),
		);
		expect(texts(result.current.queued)).toEqual(["first"]);
		expect(result.current.pending).toEqual([]);
	});
});

describe("Send now in the list", () => {
	const dock = (messages: ThreadLine["messages"]) =>
		renderWithApp(
			<RunDock
				asks={[]}
				queued={lineMessages({ paused: null, messages })}
				runId={ID}
				agent="OpenCode"
			/>,
			{ api: api() },
		);
	const buttons = (container: HTMLElement) =>
		[...container.querySelectorAll('[data-testid="composer-queued"]')].map(
			(row) => !!row.querySelector('[data-testid="queued-sendNow"]'),
		);

	it("calls its route for the message it sits on", async () => {
		const { container } = await dock([
			stored(FIRST, "first"),
			stored(SECOND, "second"),
		]);
		const second = container.querySelectorAll(
			'[data-testid="queued-sendNow"]',
		)[1] as HTMLElement;

		await act(async () => second.click());

		await vi.waitFor(() =>
			expect(sentNow).toEqual([{ id: ID, messageId: SECOND }]),
		);
	});

	it("is absent for one already sent before the others", async () => {
		const { container } = await dock([
			stored(FIRST, "first", {
				how: "interrupt",
				nowBy: { kind: "person" },
				can: ["edit", "take_back"],
			}),
			stored(SECOND, "second"),
		]);

		expect(buttons(container)).toEqual([false, true]);
	});
});
