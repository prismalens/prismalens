// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendEnvelope } from "@/lib/composer-send";

// The editor's code is held back here: the composer mounts on its own plain field.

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

const PAGE = "http://localhost/threads/t1";
const setURL = (url: string) =>
	(
		window as unknown as { happyDOM: { setURL: (u: string) => void } }
	).happyDOM.setURL(url);

let container: HTMLDivElement;
let root: Root;
let ComposerStandIn: typeof import("./ComposerStandIn").ComposerStandIn;
let Composer: typeof import("./Composer").Composer;
let releaseKit: () => void;
let idle: (() => void)[] = [];
const onSend = vi.fn((_envelope: SendEnvelope) => "sent" as const);

beforeEach(async () => {
	// The stand-in keeps module state: each test gets its own copy.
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
	// The composer asks for the editor when the page is idle; the test says when that is.
	idle = [];
	vi.stubGlobal("requestIdleCallback", (cb: () => void) => idle.push(cb));
	vi.stubGlobal("cancelIdleCallback", () => {});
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
	releaseKit();
	vi.unstubAllGlobals();
	setURL(PAGE);
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const field = () => q("composer-stand-in-field") as HTMLTextAreaElement;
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

async function swapInComposer(
	sendNeeds?: import("./Composer").ComposerProps["sendNeeds"],
) {
	await act(async () =>
		root.render(
			<Composer
				state="ready"
				scope="thread:t1"
				onSend={onSend}
				sendNeeds={sendNeeds}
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

async function answerDraft(data: null) {
	await act(async () => h.respond(data));
	await frames();
}

const editorField = () => q("composer-stand-in") as HTMLTextAreaElement | null;

/** The page goes idle and the editor's code arrives. */
async function landEditor() {
	const { preloadEditorKit } = await import("./composer/editor/load-kit");
	await act(async () => {
		for (const cb of idle.splice(0)) cb();
		releaseKit();
		await preloadEditorKit();
	});
	await frames();
	expect(q("composer-input")).not.toBeNull();
}

async function enterAndSwap(text: string) {
	await showStandIn();
	await typeStandIn(text);
	await enter();
	await swapInComposer();
	expect(editorField()?.value).toBe(text);
	expect(q("composer-input")).toBeNull();
	expect(sent()).toEqual([]);
}

describe("Enter in the composer's stand-in while the editor's code is held back", () => {
	it("sends once when the draft is read, before the editor's code lands", async () => {
		await enterAndSwap("hello");
		await answerDraft(null);
		expect(sent()).toEqual(["hello"]);
		expect(q("composer-input")).toBeNull();
		await landEditor();
		expect(sent()).toEqual(["hello"]);
	});

	it("is dropped when something the send needs fails before the draft is read, and a retry never sends it", async () => {
		await enterAndSwap("hello");
		await swapInComposer({ loading: false, failed: true });
		await swapInComposer({ loading: true, failed: false });
		await swapInComposer();
		await answerDraft(null);
		expect(sent()).toEqual([]);
		expect(editorField()?.value).toBe("hello");
	});

	it.each([
		["one line", "hello"],
		["two lines", "one\ntwo"],
	])(
		"waits for the draft when the editor's code lands first, %s",
		async (_, text) => {
			await enterAndSwap(text);
			await landEditor();
			expect(sent()).toEqual([]);
			await answerDraft(null);
			expect(sent()).toEqual([text]);
		},
	);
});
