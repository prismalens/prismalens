// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ComposerDraft,
	type HarnessStatus,
	textDoc,
} from "@prismalens/contracts";
import type { Editor } from "@tiptap/react";
import {
	act,
	type ReactNode,
	Suspense,
	startTransition,
	useState,
	useSyncExternalStore,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";

/** The draft read, answered by hand. */
const h = vi.hoisted(() => {
	const listeners = new Set<() => void>();
	const state = { answer: { data: null as unknown, isPending: true } };
	return {
		state,
		/** Times a composer built its initial state. */
		starts: 0,
		subscribe: (l: () => void) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		respond: (data: unknown) => {
			state.answer = { data, isPending: false };
			for (const l of listeners) l();
		},
	};
});

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: () => <span data-testid="model-chip" />,
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: () => <span data-testid="access-chip" />,
	effortLevels: () => [],
	useAgentChoice: () => ({ axes: { accessLevels: {} } }),
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));
vi.mock("./composer/quote", async (importOriginal) => {
	const quote = await importOriginal<typeof import("./composer/quote")>();
	return {
		...quote,
		// Read once by each composer's initial state.
		heldForThread: (...args: Parameters<typeof quote.heldForThread>) => {
			h.starts++;
			return quote.heldForThread(...args);
		},
	};
});
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => useSyncExternalStore(h.subscribe, () => h.state.answer),
	useSaveDraft: () => ({ mutateAsync: vi.fn(async () => ({ rev: 1 })) }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = "http://localhost/threads/t1";
const setURL = (url: string) =>
	(
		window as unknown as { happyDOM: { setURL: (u: string) => void } }
	).happyDOM.setURL(url);

let container: HTMLDivElement;
let root: Root;
let ComposerStandIn: typeof import("./ComposerStandIn").ComposerStandIn;
let Composer: typeof import("./Composer").Composer;
const onSend = vi.fn((_envelope: SendEnvelope) => "sent" as const);

beforeEach(async () => {
	// The stand-in keeps module state: each test gets its own copy.
	vi.resetModules();
	({ ComposerStandIn } = await import("./ComposerStandIn"));
	({ Composer } = await import("./Composer"));
	const { loadEditorKit } = await import("./composer/editor/load-kit");
	await loadEditorKit();
	onSend.mockClear();
	setURL(PAGE);
	window.localStorage.clear();
	h.state.answer = { data: null, isPending: true };
	window.matchMedia = vi.fn().mockImplementation((query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addListener: vi.fn(),
		removeListener: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		dispatchEvent: vi.fn(),
	})) as unknown as typeof window.matchMedia;
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	setURL(PAGE);
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const field = () => q("composer-stand-in-field") as HTMLTextAreaElement;
const boxText = () =>
	(q("composer-input") as HTMLElement & { editor: Editor }).editor.getText();
const standInRing = () =>
	q("composer-stand-in-frame")?.querySelectorAll('[data-ring="busy"]').length;
const sent = () => onSend.mock.calls.map(([envelope]) => envelope.text);
const frames = () => act(async () => new Promise((r) => setTimeout(r, 50)));

const showStandIn = () =>
	act(async () =>
		root.render(<ComposerStandIn placeholder="Message the agent" />),
	);

const typeStandIn = (text: string) =>
	act(async () => {
		const set = Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set;
		set?.call(field(), text);
		field().dispatchEvent(new Event("input", { bubbles: true }));
	});

async function enter(init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent("keydown", {
		key: "Enter",
		bubbles: true,
		cancelable: true,
		...init,
	});
	await act(async () => {
		field().dispatchEvent(event);
	});
	return event;
}

const composer = (
	page: { text?: string; onText?: (text: string) => void } = {},
) => (
	<Composer
		state="ready"
		scope="thread:t1"
		onSend={onSend}
		placeholder="Message the agent"
		choice={{
			harness: {
				id: "claude-code",
				label: "Claude Code",
				checked: { outcome: "answers-acp", images: true, efforts: [] },
			} as unknown as HarnessStatus,
			model: "",
			effort: null,
			accessLevel: "supervised",
		}}
		onChoice={vi.fn()}
		{...page}
	/>
);

async function swapInComposer() {
	await act(async () => root.render(composer()));
	await frames();
}

async function answerDraft(data: ComposerDraft | null) {
	await act(async () => h.respond(data));
	await frames();
}

const serverDraft = (text: string): ComposerDraft => ({
	version: 2,
	scope: "thread:t1",
	doc: textDoc(text),
	text,
	draftKey: null,
	attachments: [],
	quotes: [],
	references: [],
	choice: {},
	rev: 3,
	generation: 2,
	updatedAt: "2026-01-01T00:00:00.000Z",
});

/** Holds the box's text as a thread's page does: "" at first, then what the box reports. */
function HoldingPage({ first = "" }: { first?: string }) {
	const [text, setText] = useState(first);
	return composer({ text, onText: setText });
}

const late = { ready: false, held: Promise.resolve() };
/** Suspends after the composer beside it has rendered, so nothing of that render commits. */
function Late() {
	if (!late.ready) throw late.held;
	return null;
}

describe("Enter in the composer's stand-in", () => {
	it("is kept from adding a line and sends the typed text once the draft is read", async () => {
		await showStandIn();
		await typeStandIn("hello");
		const event = await enter();
		expect(event.defaultPrevented).toBe(true);
		await swapInComposer();
		expect(sent()).toEqual([]);
		await answerDraft(null);
		expect(sent()).toEqual(["hello"]);
	});

	it("sends once when pressed twice", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await enter();
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual(["hello"]);
	});

	it("turns Send into its busy mark, which is not there before", async () => {
		await showStandIn();
		await typeStandIn("hello");
		expect(standInRing()).toBe(0);
		await enter();
		expect(standInRing()).toBe(1);
	});

	it("is dropped by a change of the text in the stand-in", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await typeStandIn("hello there");
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
		expect(boxText()).toBe("hello there");
	});

	it("pressed again after a change sends the changed text once", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await typeStandIn("hello there");
		await enter();
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual(["hello there"]);
	});

	it("is dropped by typing in the composer while the draft loads", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await swapInComposer();
		await act(async () => {
			const box = q("composer-input") as HTMLElement & { editor: Editor };
			box.editor.chain().focus("end").insertContent("!").run();
		});
		await answerDraft(null);
		expect(sent()).toEqual([]);
		expect(boxText()).toBe("hello!");
	});

	it.each([
		["with Shift", { shiftKey: true }],
		["during an IME composition", { isComposing: true }],
	])("is left to the field %s, and sends nothing", async (_, init) => {
		await showStandIn();
		await typeStandIn("hello");
		const event = await enter(init);
		expect({
			shiftKey: event.shiftKey,
			isComposing: event.isComposing,
		}).toEqual({ shiftKey: false, isComposing: false, ...init });
		expect(event.defaultPrevented).toBe(false);
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
	});

	it("on blank text sends nothing and shows no busy mark", async () => {
		await showStandIn();
		await typeStandIn("  \n ");
		await enter();
		expect(standInRing()).toBe(0);
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
	});

	it.each([
		["one line", "hello"],
		["two lines", "one\ntwo"],
	])(
		"still sends once when the saved draft that arrives is empty, %s",
		async (_, text) => {
			await showStandIn();
			await typeStandIn(text);
			await enter();
			await swapInComposer();
			await answerDraft(serverDraft(""));
			expect(sent()).toEqual([text]);
		},
	);

	it("sends nothing when a saved draft arrives, and shows it before the typed text", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await swapInComposer();
		await answerDraft(serverDraft("saved "));
		expect(sent()).toEqual([]);
		expect(boxText()).toBe("saved hello");
	});

	it("is dropped when the page's address changes before the composer mounts", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		window.history.pushState({}, "", "/threads/t2");
		expect(window.location.pathname).toBe("/threads/t2");
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
	});

	it("is dropped when its stand-in leaves and another one mounts", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await act(async () => root.render(null));
		await showStandIn();
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
		expect(boxText()).toBe("hello");
	});

	it("sends both lines of a two-line message", async () => {
		await showStandIn();
		await typeStandIn("one\ntwo");
		await enter();
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual(["one\ntwo"]);
	});

	it("is still sent after React throws away the composer's first render", async () => {
		const page = (children: ReactNode) => (
			<Suspense fallback={null}>{children}</Suspense>
		);
		let release = () => {};
		late.held = new Promise<void>((r) => {
			release = r;
		});
		late.ready = false;
		await act(async () =>
			root.render(page(<ComposerStandIn placeholder="Message the agent" />)),
		);
		await typeStandIn("hello");
		await enter();
		h.starts = 0;
		await act(async () =>
			startTransition(() =>
				root.render(
					page(
						<>
							{composer()}
							<Late />
						</>,
					),
				),
			),
		);
		// The composer's initial state was built, and the page still shows the stand-in.
		expect(h.starts).toBe(1);
		expect(field().value).toBe("hello");
		expect(q("composer-input")).toBeNull();

		h.starts = 0;
		await act(async () => {
			late.ready = true;
			release();
		});
		await frames();
		// Built again from nothing: the first render's state was not kept.
		expect(h.starts).toBe(1);
		await answerDraft(null);
		expect(sent()).toEqual(["hello"]);
	});

	const swapInPage = async (page: ReactNode) => {
		await act(async () => root.render(page));
		await frames();
	};

	it("keeps the typed text on a page that holds the box's text", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await swapInPage(<HoldingPage />);
		expect.soft(boxText(), "after the swap").toBe("hello");
		await answerDraft(null);
		expect(boxText()).toBe("hello");
		expect(sent()).toEqual([]);
	});

	it("sends the typed text once from a page that holds the box's text", async () => {
		await showStandIn();
		await typeStandIn("hello");
		await enter();
		await swapInPage(<HoldingPage />);
		await answerDraft(null);
		expect(sent()).toEqual(["hello"]);
	});

	it("reports the typed text once to a page that only listens", async () => {
		const onText = vi.fn();
		await showStandIn();
		await typeStandIn("hello");
		await swapInPage(composer({ onText }));
		await answerDraft(null);
		expect(onText.mock.calls).toEqual([["hello"]]);
		expect(boxText()).toBe("hello");
	});

	it("shows the page's own text when nothing was typed in the stand-in", async () => {
		await showStandIn();
		await swapInPage(<HoldingPage first="kept" />);
		await answerDraft(null);
		expect(boxText()).toBe("kept");
		expect(sent()).toEqual([]);
	});
});
