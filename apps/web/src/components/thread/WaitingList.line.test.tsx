// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The waiting messages at the end of the conversation, fed by the thread's stored line. */
import type { ThreadLine } from "@prismalens/wire";
import { act, type ReactNode } from "react";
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
import { lineMessages, type WaitingMessage } from "@/lib/thread-events";
import { loadThreadSchemas } from "@/lib/thread-schemas-load";
import { type ApiMap, renderHookWithApp, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { useThreadRun } from "./useThreadRun";
import { WaitingList } from "./WaitingList";

// No router runs here: a link is drawn as where it leads.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({
		to,
		params,
		children,
		...rest
	}: {
		to: string;
		params?: { id?: string };
		children?: ReactNode;
	}) => (
		<a {...rest} href={to.replace("$id", params?.id ?? "")}>
			{children}
		</a>
	),
}));

// What a hint says beside its label, with its keys, kept where a case can read it.
vi.mock("@/components/shared/Hint", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/shared/Hint")>()),
	Hint: ({
		children,
		label,
		meta,
		keys,
	}: {
		children: ReactNode;
		label?: ReactNode;
		meta?: string;
		keys?: string[];
	}) => (
		<>
			{children}
			{typeof label === "string" && label.endsWith(": Not saved yet") && (
				<span hidden data-testid="hint-why">
					{label}
				</span>
			)}
			{/^\d+ of \d+:/.test(meta ?? "") && (
				<span hidden data-testid="hint-place">
					{meta}
				</span>
			)}
			{meta === "With an empty box" && (
				<span hidden data-testid="hint-meta">
					{`${meta} ${keys?.join("+")}`}
				</span>
			)}
		</>
	),
}));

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
	"threadRuns.get": () => ({ id: ID, status, workspace: null }),
	"threadRuns.getStatus": {},
	"threadRuns.windowIndex": index,
	"threadRuns.openWindow": {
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
	"threadRuns.line": () => line,
	"threadRuns.message": { messageId: FIRST, state: "queued" },
	"threadRuns.sendMessageNow": (req) => {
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
			() => useThreadRun(ID, { windowed: {} }),
			{ api: api() },
		);
		await waitForUi(() => expect(result.current.ended).toBe(true));
		await waitForUi(() =>
			expect(texts(result.current.queued)).toEqual(["first", "second"]),
		);
	});

	it("lists a message once when it was just sent and is then stored", async () => {
		const { result, queryClient } = await renderHookWithApp(
			() => useThreadRun(ID, { windowed: {} }),
			{ api: api() },
		);
		await waitForUi(() => expect(result.current.isActive).toBe(true));
		await act(async () => {
			await result.current.sendMessage("first", "queue");
		});
		expect(texts(result.current.queued)).toEqual(["first"]);

		line = { paused: null, messages: [stored(FIRST, "first")] };
		await act(async () => {
			await queryClient.invalidateQueries({
				queryKey: orpc.threadRuns.line.key(),
			});
		});

		await waitForUi(() =>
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
			<WaitingList
				queued={lineMessages({ paused: null, messages })}
				runId={ID}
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

		await waitForUi(() =>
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

const listed = (queued: WaitingMessage[]) => (
	<>
		<button type="button" data-testid="outside">
			outside
		</button>
		<WaitingList queued={queued} runId={ID} />
	</>
);
const one = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const all = (id: string) => [
	...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const shown = () => all("waiting-text").map((e) => e.textContent);
const more = () => one("waiting-more")?.textContent ?? null;
const click = (el: HTMLElement | null | undefined) =>
	act(async () => el?.click());
/** A press this soon after a row has left is not taken. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 550)));

const editingAt = (
	placeOf: (m: WaitingMessage) => "here" | "left" | "elsewhere" | null,
) => ({
	open: null,
	placeOf,
	start: vi.fn(),
	cancel: vi.fn(),
	changed: vi.fn(),
	save: vi.fn(),
	removed: vi.fn(),
	pending: false,
});

describe("the waiting rows", () => {
	it("shows three and says how many more there are, from whom and with how many files", async () => {
		const file = { id: "a", name: "a.txt", mimeType: "text/plain", size: 1 };
		await renderWithApp(
			listed([
				...rows(3),
				row(4),
				row(5, { from: "Fix the login page", kind: "thread" }),
				row(6, {
					attachments: [
						file,
						{ ...file, id: "b" },
					] as WaitingMessage["attachments"],
				}),
				row(7, { from: "Fix the login page", kind: "thread" }),
				row(8),
			]),
			{ api: api() },
		);
		expect(shown()).toEqual(["message 1", "message 2", "message 3"]);
		expect(more()).toBe("5 more: 3 from you, Fix the login page, 2 files");

		await click(one("waiting-more"));
		expect(all("waiting-row")).toHaveLength(8);
		expect(more()).toBe("Show fewer");

		await click(one("waiting-more"));
		expect(all("waiting-row")).toHaveLength(3);
	});

	it("counts the files of its own folded messages without naming anyone", async () => {
		const file = { id: "a", name: "a.txt", mimeType: "text/plain", size: 1 };
		await renderWithApp(
			listed([
				...rows(3),
				row(4, { attachments: [file] as WaitingMessage["attachments"] }),
			]),
			{ api: api() },
		);
		expect(more()).toBe("1 more: 1 file");
		// Cut short, the fold's words can still be read whole.
		expect(
			one("waiting-more")?.querySelector("[data-full-text]")?.textContent,
		).toBe("1 more: 1 file");
	});

	it("says Goes next and its place in the queue on the first alone", async () => {
		await renderWithApp(listed(rows(3)), { api: api() });
		expect(
			all("waiting-row").map((r) => [
				r.querySelector('[data-testid="waiting-why"]')?.textContent ?? null,
				r.querySelector('[data-testid="hint-place"]')?.textContent ?? null,
			]),
		).toEqual([
			["Goes next", "1 of 3: Waiting"],
			[null, null],
			[null, null],
		]);
	});

	const offers = () =>
		all("waiting-row").map((r) =>
			[...r.querySelectorAll('[data-testid^="queued-"]')].map((b) => [
				b.getAttribute("aria-label"),
				b.getAttribute("aria-disabled"),
			]),
		);

	it("can neither edit nor remove a message the server has not answered for", async () => {
		await renderWithApp(
			<WaitingList
				queued={[row(1, { messageId: undefined })]}
				editing={editingAt(() => null)}
				runId={ID}
			/>,
			{ api: api() },
		);
		expect(offers()).toEqual([
			[
				["Edit", "true"],
				["Remove", "true"],
			],
		]);
		expect(all("hint-why").map((e) => e.textContent)).toEqual([
			"Edit: Not saved yet",
			"Remove: Not saved yet",
		]);
	});

	it("offers nothing on a message that is on its way to the agent", async () => {
		await renderWithApp(
			<WaitingList
				queued={rows(2)}
				crossing={new Set(["m1"])}
				editing={editingAt(() => null)}
				runId={ID}
			/>,
			{ api: api() },
		);
		expect(offers()).toEqual([
			[],
			[
				["Edit", null],
				["Remove", null],
			],
		]);
	});

	it("keeps what is folded folded while an open one waits", async () => {
		const app = await renderWithApp(listed(rows(5)), { api: api() });

		await app.rerender(listed(rows(5).slice(1)));
		expect(shown()).toEqual(["message 2", "message 3"]);
		expect(more()).toBe("2 more");

		await app.rerender(listed(rows(5).slice(3)));
		expect(shown()).toEqual(["message 4", "message 5"]);
		expect(more()).toBeNull();
	});

	it("shows one on a short touch screen", async () => {
		const { matchMedia, visualViewport } = window;
		window.matchMedia = ((query: string) => ({
			matches: query.includes("coarse"),
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		Object.defineProperty(window, "visualViewport", {
			configurable: true,
			value: {
				height: 400,
				addEventListener() {},
				removeEventListener() {},
			},
		});
		try {
			await renderWithApp(listed(rows(3)), { api: api() });
			expect(shown()).toEqual(["message 1"]);
			expect(more()).toBe("2 more");
		} finally {
			window.matchMedia = matchMedia;
			Object.defineProperty(window, "visualViewport", {
				configurable: true,
				value: visualViewport,
			});
		}
	});

	it("always shows the one being edited here, as a fourth row", async () => {
		await renderWithApp(
			<WaitingList
				queued={rows(6)}
				editing={editingAt((m) => (m.messageId === "m6" ? "here" : null))}
				editor={<textarea data-testid="edit-field" />}
				runId={ID}
			/>,
			{ api: api() },
		);
		expect(all("waiting-row").map((r) => r.dataset.state)).toEqual([
			"waiting",
			"waiting",
			"waiting",
			"here",
		]);
		expect(shown()).toEqual(["message 1", "message 2", "message 3"]);
		expect(
			one("waiting-editing")?.contains(one("edit-field") as HTMLElement),
		).toBe(true);
		expect(more()).toBe("2 more");
	});

	it("hands the focus of a row that goes to the first that waits", async () => {
		const app = await renderWithApp(listed(rows(3)), { api: api() });
		await act(async () => all("waiting-row")[1]?.focus());

		await app.rerender(listed([row(1), row(3)]));

		await waitForUi(() =>
			expect(document.activeElement).toBe(all("waiting-row")[0]),
		);
	});

	it("takes no press for half a second after a row has left", async () => {
		const asked: unknown[] = [];
		const app = await renderWithApp(listed(rows(2)), {
			api: {
				...api(),
				"threadRuns.withdrawMessage": (r) => {
					asked.push(r.params);
					return { state: "withdrawn" };
				},
			},
		});
		await app.rerender(listed([row(2)]));

		await click(one("queued-remove"));
		expect(asked).toEqual([]);

		await settle();
		await click(one("queued-remove"));
		await waitForUi(() => expect(asked).toEqual([{ id: ID, messageId: "m2" }]));
	});
});

describe("what a waiting row draws", () => {
	const picture = {
		id: "11111111-0000-4000-8000-000000000001",
		name: "chart.png",
		mimeType: "image/png",
		size: 3,
		width: 800,
		height: 600,
	};

	it("shows a picture sent without words, its place held before it loads", async () => {
		const tall = { ...picture, id: picture.id.replace(/1$/, "2"), width: 600 };
		await renderWithApp(
			listed([
				row(1, {
					text: "",
					attachments: [
						picture,
						{ ...tall, name: "tall.png", height: 800 },
					] as WaitingMessage["attachments"],
				}),
			]),
			{ api: api() },
		);
		const images = [...(one("waiting-row")?.querySelectorAll("img") ?? [])];
		expect(images.map((i) => i.alt)).toEqual(["chart.png", "tall.png"]);
		const [wide, narrow] = images.map((i) => Number.parseFloat(i.style.width));
		expect(narrow).toBeGreaterThan(0);
		expect(wide).toBeGreaterThan(narrow as number);
		expect(images.map((i) => i.classList.contains("h-16"))).toEqual([
			true,
			true,
		]);
	});

	it("shows the quote a message carries", async () => {
		await renderWithApp(
			listed([
				row(1, {
					quotes: [
						{
							source: { threadId: ID, kind: "transcript" },
							text: "the pool is exhausted",
						},
					] as WaitingMessage["quotes"],
				}),
			]),
			{ api: api() },
		);
		expect(one("waiting-row")?.textContent).toContain("the pool is exhausted");
	});

	it.each(["thread", "child"] as const)(
		"links a %s's waiting message to it when the line stores no link",
		async (kind) => {
			const from = "cccccccc-0000-4000-8000-000000000003";
			await renderWithApp(
				listed(
					lineMessages({
						paused: null,
						messages: [
							stored(FIRST, "first", {
								origin: { kind, id: from, name: "Fix the login page" },
							}),
						],
					}),
				),
				{ api: api() },
			);
			const link = one("waiting-row")?.querySelector(
				'[data-testid="transcript-starter"]',
			);
			expect([link?.textContent, link?.getAttribute("href")]).toEqual([
				"Fix the login page",
				`/threads/${from}`,
			]);
		},
	);

	it("puts your own on the right and another thread's across the row, linked to it", async () => {
		const from = "cccccccc-0000-4000-8000-000000000003";
		await renderWithApp(
			listed([
				row(1),
				row(2, {
					from: "Fix the login page",
					kind: "thread",
					link: `/threads/${from}`,
				}),
			]),
			{ api: api() },
		);
		const [own, other] = all("waiting-row");
		const link = other?.querySelector('[data-testid="transcript-starter"]');
		expect([link?.textContent, link?.getAttribute("href")]).toEqual([
			"Fix the login page",
			`/threads/${from}`,
		]);
		expect(
			[own, other].map(
				(r) => r?.firstElementChild?.classList.contains("self-end") ?? null,
			),
		).toEqual([true, false]);
	});
});

describe("the key on a row", () => {
	const keyed = () =>
		all("waiting-row").map(
			(r) => r.querySelector('[data-testid="hint-meta"]')?.textContent ?? null,
		);

	it("is named on the first one not being edited, on no other", async () => {
		await renderWithApp(
			listed([
				row(1, { editId: "e1", canSendNow: true }),
				row(2, { canSendNow: true }),
				row(3, { canSendNow: true }),
			]),
			{ api: api() },
		);
		expect(keyed()).toEqual([null, "With an empty box Ctrl+Enter", null]);
	});
});

describe("a row whose message is being edited", () => {
	it.each<["left" | "elsewhere", string, [string, string][]]>([
		[
			"left",
			"You are still editing this",
			[
				["queued-edit", "Go on editing"],
				["queued-cancelEdit", "Cancel edit"],
				["queued-remove", "Remove"],
			],
		],
		[
			"elsewhere",
			"Editing on another device",
			[
				["queued-edit", "Edit here"],
				["queued-remove", "Remove"],
			],
		],
	])(
		"says so when it is %s, and offers no Send now",
		async (place, words, buttons) => {
			await renderWithApp(
				<WaitingList
					queued={[row(1, { editId: "e1", canSendNow: true })]}
					editing={editingAt(() => place)}
					runId={ID}
				/>,
				{ api: api() },
			);
			expect(one("waiting-edit-state")?.textContent).toBe(words);
			expect(one("waiting-row")?.dataset.state).toBe(place);
			expect(
				[
					...document.querySelectorAll<HTMLElement>('[data-testid^="queued-"]'),
				].map((b) => [b.dataset.testid, b.getAttribute("aria-label")]),
			).toEqual(buttons);
		},
	);

	it("offers Cancel and Save in its own bubble when it is edited here, and no Send now or Remove", async () => {
		const editing = editingAt(() => "here");
		const onSave = vi.fn();
		await renderWithApp(
			<WaitingList
				queued={[row(1, { editId: "e1", canSendNow: true })]}
				editing={editing}
				editor={<textarea />}
				onSave={onSave}
				runId={ID}
			/>,
			{ api: api() },
		);
		expect(one("waiting-row")?.dataset.state).toBe("here");
		expect(all("queued-sendNow")).toEqual([]);
		expect(all("queued-remove")).toEqual([]);

		await click(one("edit-save"));
		await click(one("edit-cancel"));

		expect(onSave).toHaveBeenCalledTimes(1);
		expect(editing.cancel).toHaveBeenCalledTimes(1);
	});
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
