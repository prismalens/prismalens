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
import { DockLeadProvider } from "@/components/thread/composer/dock-lead";
import { orpc } from "@/lib/api/orpc-client";
import { lineMessages, type WaitingMessage } from "@/lib/investigation-events";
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
		[...container.querySelectorAll('[data-testid="waiting-row"]')].map(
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

	it("is absent on one already sent now", async () => {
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

/** A waiting message as the dock is given it. */
const row = (
	n: number,
	over: Partial<WaitingMessage> = {},
): WaitingMessage => ({
	key: `m${n}`,
	messageId: `m${n}`,
	text: `message ${n}`,
	attachments: [],
	why: "Waiting",
	...over,
});
const rows = (count: number) =>
	Array.from({ length: count }, (_, i) => row(i + 1));

const listed = (queued: WaitingMessage[], handed: string[] = []) => (
	<>
		<button type="button" data-testid="outside">
			outside
		</button>
		<RunDock
			asks={[]}
			queued={queued}
			handed={new Set(handed)}
			runId={ID}
			agent="OpenCode"
		/>
	</>
);
const one = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [
	...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const shown = () => all("waiting-text").map((e) => e.textContent);
const states = () => all("waiting-row").map((e) => e.dataset.state);
const click = (el: HTMLElement | null | undefined) =>
	act(async () => el?.click());

describe("the waiting rows", () => {
	it("shows three and says how many more there are and from whom", async () => {
		await renderWithApp(
			listed([
				...rows(3),
				row(4),
				row(5, { from: "Fix the login page", kind: "thread" }),
				row(6),
				row(7, { from: "Fix the login page", kind: "thread" }),
				row(8),
			]),
			{ api: api() },
		);
		expect(shown()).toEqual(["message 1", "message 2", "message 3"]);
		expect(one("waiting-more")?.textContent).toBe(
			"5 more: 3 from you, Fix the login page",
		);
		await click(one("waiting-more"));
		expect(all("waiting-row")).toHaveLength(8);
		await click(one("waiting-more"));
		expect(all("waiting-row")).toHaveLength(3);
	});

	it("says who sent a row that isn't yours", async () => {
		await renderWithApp(
			listed([row(1), row(2, { from: "Deploy bot", kind: "app" })]),
			{ api: api() },
		);
		expect(shown()).toEqual(["message 1", "Deploy bot: message 2"]);
	});

	it("always shows the one being edited here, as a fourth row", async () => {
		const editing = {
			open: null,
			placeOf: (m: WaitingMessage) =>
				m.messageId === "m6" ? ("here" as const) : null,
			start: () => {},
			cancel: () => {},
			changed: () => {},
			save: async () => {},
			removed: () => {},
			pending: false,
		};
		await renderWithApp(
			<RunDock
				asks={[]}
				queued={rows(6)}
				editing={editing}
				runId={ID}
				agent="OpenCode"
			/>,
			{ api: api() },
		);
		expect(shown()).toEqual([
			"message 1",
			"message 2",
			"message 3",
			"message 6",
		]);
		expect(one("waiting-more")?.textContent).toBe("2 more: 2 from you");
	});

	it("opens the whole message on a click on its text, and closes it on another", async () => {
		const long = "first line\nsecond line";
		await renderWithApp(listed([row(1, { text: long })]), { api: api() });
		expect(one("waiting-full")).toBeNull();
		await click(one("waiting-text"));
		expect(one("waiting-full")?.textContent).toBe(long);
		await click(one("waiting-text"));
		expect(one("waiting-full")).toBeNull();
	});

	it.each<[number, string | null]>([
		[59, null],
		[60, "1 min"],
		[59 * 60, "59 min"],
		[60 * 60, "1 h"],
		[23 * 3600, "23 h"],
		[24 * 3600, "1 d"],
	])("gives a message %i seconds old the age %s", async (seconds, words) => {
		const at = new Date(Date.now() - seconds * 1000).toISOString();
		await renderWithApp(listed([row(1, { at })]), { api: api() });
		expect(one("waiting-age")?.textContent ?? null).toBe(words);
	});
});

describe("the list while the pointer or the keyboard is on it", () => {
	const pointer = (type: "pointerover" | "pointerout") =>
		act(async () => {
			one("waiting-list")?.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					pointerType: "mouse",
					relatedTarget: document.body,
				}),
			);
		});

	it("keeps a row that goes in its place, says why, and only counts a new one", async () => {
		const app = await renderWithApp(listed(rows(3)), { api: api() });
		await pointer("pointerover");

		await app.rerender(listed([row(3), row(4)], ["m1"]));

		expect(shown()).toEqual(["message 1", "message 2", "message 3"]);
		expect(states()).toEqual(["gone", "gone", "waiting"]);
		expect(all("waiting-gone").map((e) => e.textContent)).toEqual([
			"Handed over",
			"No longer waiting",
		]);
		expect(one("waiting-more")?.textContent).toBe("1 more: 1 from you");

		await pointer("pointerout");

		expect(shown()).toEqual(["message 3", "message 4"]);
		expect(states()).toEqual(["waiting", "waiting"]);
		expect(one("waiting-more")).toBeNull();
	});

	it("says Removed on a row removed here", async () => {
		const app = await renderWithApp(listed(rows(2)), {
			api: {
				...api(),
				"investigations.withdrawMessage": { state: "withdrawn" },
			},
		});
		await pointer("pointerover");

		await click(all("queued-remove")[0]);
		await vi.waitFor(() =>
			expect(all("waiting-gone").map((e) => e.textContent)).toEqual([
				"Removed",
			]),
		);
		await app.rerender(listed([row(2)]));

		expect(shown()).toEqual(["message 1", "message 2"]);
	});

	it("holds still under keyboard focus, gives the gone row's place the focus, and closes up on leaving", async () => {
		const app = await renderWithApp(listed(rows(3)), { api: api() });
		await act(async () => all("waiting-text")[1]?.focus());

		await app.rerender(listed([row(1), row(3)]));

		expect(states()).toEqual(["waiting", "gone", "waiting"]);
		expect(document.activeElement).toBe(all("waiting-row")[1]);

		await act(async () => one("outside")?.focus());

		expect(shown()).toEqual(["message 1", "message 3"]);
	});
});

describe("the key on a row", () => {
	const inBox = (empty: boolean) => (
		<DockLeadProvider lead="send" empty={empty} setAskWaiting={() => {}}>
			<RunDock
				asks={[]}
				queued={[
					row(1, { editId: "e1", canSendNow: true }),
					row(2, { canSendNow: true }),
					row(3, { canSendNow: true }),
				]}
				runId={ID}
				agent="OpenCode"
			/>
		</DockLeadProvider>
	);
	const keyed = () =>
		all("waiting-row").map((r) => r.querySelector("kbd")?.textContent ?? null);

	it("is on the first one not being edited, only while the box is empty", async () => {
		const app = await renderWithApp(inBox(true), { api: api() });
		expect(keyed()).toEqual([null, "Ctrl ↵", null]);
		await app.rerender(inBox(false));
		expect(keyed()).toEqual([null, null, null]);
	});
});

describe("a row whose message is being edited", () => {
	const editing = (place: "here" | "left" | "elsewhere") => ({
		open: null,
		placeOf: () => place,
		start: vi.fn(),
		cancel: vi.fn(),
		changed: vi.fn(),
		save: vi.fn(),
		removed: vi.fn(),
		pending: false,
	});

	it.each<["here" | "left" | "elsewhere", string, [string, string][]]>([
		["here", "Editing", [["queued-remove", ""]]],
		[
			"left",
			"You are still editing this",
			[
				["queued-edit", "Go on editing"],
				["queued-cancelEdit", "Cancel edit"],
				["queued-remove", ""],
			],
		],
		[
			"elsewhere",
			"Editing on another device",
			[
				["queued-edit", "Edit here"],
				["queued-remove", ""],
			],
		],
	])(
		"says so when it is %s, and offers no Send now",
		async (place, words, buttons) => {
			await renderWithApp(
				<RunDock
					asks={[]}
					queued={[row(1, { editId: "e1", canSendNow: true })]}
					editing={editing(place)}
					runId={ID}
					agent="OpenCode"
				/>,
				{ api: api() },
			);
			expect(one("waiting-edit-state")?.textContent).toBe(words);
			expect(one("waiting-row")?.dataset.state).toBe(place);
			expect(
				[
					...document.querySelectorAll<HTMLElement>('[data-testid^="queued-"]'),
				].map((b) => [b.dataset.testid, b.textContent]),
			).toEqual(buttons);
		},
	);
});

it("marks what a held line lets by, and nothing on a line that isn't held", () => {
	const messages = [
		stored(FIRST, "One", { why: { code: "preparing", text: "Starting" } }),
		stored(SECOND, "Two", { why: { code: "paused", text: "Stopped" } }),
	];
	const by = { kind: "person" as const };
	const paused = {
		by,
		cause: "stop" as const,
		since: "2026-12-20T00:00:00.000Z",
	};
	const passes = (l: ThreadLine) => lineMessages(l).map((m) => m.passesHold);
	expect(passes({ paused, messages })).toEqual([true, undefined]);
	expect(passes({ paused: null, messages })).toEqual([undefined, undefined]);
});
