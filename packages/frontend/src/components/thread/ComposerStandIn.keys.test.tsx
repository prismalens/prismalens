// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type HarnessStatus, textDoc } from "@prismalens/contracts";
import type { Editor } from "@tiptap/react";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";

// One table of keys for the three message boxes: the editor, the composer's plain
// field while the editor's code loads, and the page's field before the composer.

/** The draft read, answered by hand. */
const h = vi.hoisted(() => {
	const listeners = new Set<() => void>();
	const state = { answer: { data: null as unknown, isPending: true } };
	return {
		state,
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

let container: HTMLDivElement;
let root: Root;
let ComposerStandIn: typeof import("./ComposerStandIn").ComposerStandIn;
let Composer: typeof import("./Composer").Composer;
let releaseKit: () => void;
let idle: (() => void)[] = [];
const onSend = vi.fn(
	(_envelope: SendEnvelope, _now: boolean) => "sent" as const,
);

beforeEach(async () => {
	// The stand-in and the editor's loader keep module state: each test gets its own copy.
	vi.resetModules();
	({ ComposerStandIn } = await import("./ComposerStandIn"));
	({ Composer } = await import("./Composer"));
	let release = () => {};
	const held = new Promise<void>((r) => {
		release = r;
	});
	vi.doMock("./composer/editor/kit", async () => {
		await held;
		return vi.importActual("./composer/editor/kit");
	});
	releaseKit = release;
	idle = [];
	vi.stubGlobal("requestIdleCallback", (cb: () => void) => idle.push(cb));
	vi.stubGlobal("cancelIdleCallback", () => {});
	onSend.mockClear();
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
	releaseKit();
	vi.unstubAllGlobals();
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const frames = () => act(async () => new Promise((r) => setTimeout(r, 50)));
const editor = () =>
	(q("composer-input") as HTMLElement & { editor: Editor }).editor;

type State = "ready" | "live";

async function mountComposer(state: State) {
	await act(async () =>
		root.render(
			<Composer
				state={state}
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
			/>,
		),
	);
	await frames();
}

async function landEditor() {
	const { preloadEditorKit } = await import("./composer/editor/load-kit");
	await act(async () => {
		for (const cb of idle.splice(0)) cb();
		releaseKit();
		await preloadEditorKit();
	});
	await frames();
}

async function answerDraft() {
	await act(async () => h.respond(null));
	await frames();
}

/** Puts `text` in a plain field with the caret after `caret` characters. */
async function fill(id: string, text: string, caret: number) {
	const field = q(id) as HTMLTextAreaElement;
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, text);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	field.setSelectionRange(caret, caret);
	expect([field.value, field.selectionStart, field.selectionEnd]).toEqual([
		text,
		caret,
		caret,
	]);
	return field;
}

async function press(target: HTMLElement, init: KeyboardEventInit) {
	const event = new KeyboardEvent("keydown", {
		key: "Enter",
		code: "Enter",
		bubbles: true,
		cancelable: true,
		...init,
	});
	// The event carries what the row says, or the row proves nothing.
	expect(event).toMatchObject(init);
	await act(async () => {
		target.dispatchEvent(event);
	});
	return event;
}

interface Row {
	name: string;
	text: string;
	/** Characters before the caret; absent is the end. */
	caret?: number;
	init: KeyboardEventInit;
	state?: State;
	/** What onSend got: the text and `now`. */
	sent: [string, boolean][];
	/** A plain field keeps the browser from acting on the key. */
	prevented: boolean;
	/** The editor's own new line: its text right after the key. */
	editorText?: string;
}

const open = "```js\nconst a = 1";
const closed = "```\na\n```\nplease run it";
const plain = "please run it";
const sends = (text: string, now = false) => ({
	sent: [[text, now]] as [string, boolean][],
	prevented: true,
});
const stays = { sent: [] as [string, boolean][], prevented: false };

const rows: Row[] = [
	{ name: "Enter", text: plain, init: {}, ...sends(plain) },
	{ name: "Shift+Enter", text: plain, init: { shiftKey: true }, ...stays },
	{ name: "Alt+Enter", text: plain, init: { altKey: true }, ...stays },
	{
		name: "Enter while composing",
		text: plain,
		init: { isComposing: true },
		...stays,
	},
	{
		name: "Enter with keyCode 229",
		text: plain,
		init: { keyCode: 229, isComposing: false },
		...stays,
	},
	{
		name: "Enter inside an unclosed fence",
		text: open,
		init: {},
		...stays,
		editorText: "```js\nconst a = 1\n",
	},
	{
		name: "Enter on a fence's opening line",
		text: "```js",
		init: {},
		...stays,
		editorText: "```js\n\n```",
	},
	{
		name: "Enter after a closed fence",
		text: closed,
		init: {},
		...sends(closed),
	},
	{
		name: "Enter inside a closed fence",
		text: closed,
		caret: "```\na".length,
		init: {},
		...stays,
		editorText: "```\na\n\n```\nplease run it",
	},
	{
		name: "Ctrl+Enter inside an unclosed fence",
		text: open,
		init: { ctrlKey: true },
		...sends(open),
	},
	{
		name: "Cmd+Enter inside an unclosed fence",
		text: open,
		init: { metaKey: true },
		...sends(open),
	},
	{
		name: "Ctrl+Enter while the agent works",
		text: plain,
		init: { ctrlKey: true },
		state: "live",
		...sends(plain, true),
	},
	{
		name: "Enter while the agent works",
		text: plain,
		init: {},
		state: "live",
		...sends(plain),
	},
	{
		name: "Ctrl+Enter while the agent is idle",
		text: plain,
		init: { ctrlKey: true },
		...sends(plain),
	},
];

/** One key in one box, then the page finishes loading. */
type Box = (row: Row) => Promise<object>;

const sent = () =>
	onSend.mock.calls.map(([envelope, now]) => [envelope.text, now]);

const loadedEditor: Box = async (row) => {
	const { loadEditorKit } = await import("./composer/editor/load-kit");
	releaseKit();
	await loadEditorKit();
	await mountComposer(row.state ?? "ready");
	await act(async () => {
		editor().commands.setContent(textDoc(row.text));
		// The first text node's end is the caret for a row that puts it inside the fence.
		let inside = 0;
		editor().state.doc.descendants((node, pos) => {
			if (node.text === "a") inside = pos + 1;
		});
		editor().commands.setTextSelection(
			row.caret === undefined ? editor().state.doc.content.size - 1 : inside,
		);
	});
	const text = () => editor().getText({ blockSeparator: "\n" });
	expect(text()).toBe(row.text);
	await press(q("composer-input") as HTMLElement, row.init);
	const after = text();
	await answerDraft();
	return row.editorText === undefined
		? { sent: sent() }
		: { sent: sent(), editorText: after };
};

const composerField: Box = async (row) => {
	await mountComposer(row.state ?? "ready");
	const field = await fill(
		"composer-stand-in",
		row.text,
		row.caret ?? row.text.length,
	);
	const event = await press(field, row.init);
	await answerDraft();
	await landEditor();
	expect(q("composer-input")).not.toBeNull();
	return { sent: sent(), prevented: event.defaultPrevented };
};

const pageField: Box = async (row) => {
	await act(async () =>
		root.render(<ComposerStandIn placeholder="Message the agent" />),
	);
	const field = await fill(
		"composer-stand-in-field",
		row.text,
		row.caret ?? row.text.length,
	);
	const event = await press(field, row.init);
	await mountComposer(row.state ?? "ready");
	await answerDraft();
	await landEditor();
	expect(q("composer-input")).not.toBeNull();
	return { sent: sent(), prevented: event.defaultPrevented };
};

const expectedIn = {
	editor: (row: Row) =>
		row.editorText === undefined
			? { sent: row.sent }
			: { sent: row.sent, editorText: row.editorText },
	plain: (row: Row) => ({ sent: row.sent, prevented: row.prevented }),
};

describe.each([
	["the loaded editor", loadedEditor, expectedIn.editor],
	["the composer's plain field", composerField, expectedIn.plain],
	["the page's field", pageField, expectedIn.plain],
])("a key in %s", (_, box, expected) => {
	it.each(rows)("$name", async (row) => {
		expect(await box(row)).toEqual(expected(row));
	});
});
