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
	useLayoutEffect,
	useSyncExternalStore,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The server's answer, and typing run in a commit's layout phase: before its passive effects. */
const h = vi.hoisted(() => {
	const listeners = new Set<() => void>();
	const state = {
		answer: { data: null as unknown, isPending: false },
		onAnswer: null as (() => void) | null,
		onHanded: null as ((ed: unknown) => void) | null,
	};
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
	useServerDraft: () => {
		const answer = useSyncExternalStore(h.subscribe, () => h.state.answer);
		useLayoutEffect(() => {
			if (answer.isPending) return;
			const type = h.state.onAnswer;
			h.state.onAnswer = null;
			type?.();
		}, [answer]);
		return answer;
	},
	useSaveDraft: () => ({ mutateAsync: vi.fn(async () => ({ rev: 1 })) }),
}));
vi.mock("./composer/editor/kit", async (importOriginal) => {
	const kit = await importOriginal<typeof import("./composer/editor/kit")>();
	const { useRef } = await import("react");
	return {
		...kit,
		EditorHost: (props: Parameters<typeof kit.EditorHost>[0]) => {
			const handed = useRef<Editor | null>(null);
			// No deps: runs in the composer's re-render that first holds the editor.
			useLayoutEffect(() => {
				const type = h.state.onHanded;
				if (!handed.current || !type) return;
				h.state.onHanded = null;
				type(handed.current);
			});
			return (
				<kit.EditorHost
					{...props}
					onEditor={(ed) => {
						handed.current = ed;
						props.onEditor(ed);
					}}
				/>
			);
		},
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	window.localStorage.clear();
	h.state.answer = { data: null, isPending: true };
	h.state.onAnswer = null;
	h.state.onHanded = null;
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
});

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const box = () => q("composer-input") as HTMLElement & { editor: Editor };
const boxText = () => box().editor.getText();
const sendDisabled = () => (q("composer-send") as HTMLButtonElement).disabled;
const frames = () => act(async () => new Promise((r) => setTimeout(r, 50)));
const type = (ed: Editor, text: string) =>
	ed.view.dispatch(ed.state.tr.insertText(text));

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

async function renderBox(onSend = vi.fn()) {
	const { loadEditorKit } = await import("./composer/editor/load-kit");
	await loadEditorKit();
	const { Composer } = await import("./Composer");
	await act(async () =>
		root.render(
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
			/>,
		),
	);
	await frames();
}

/** Answers the pending draft read, typing `text` before the answer's passive effects run. */
async function answerWhileTyping(draft: ComposerDraft, text: string) {
	let typed = 0;
	h.state.onAnswer = () => {
		typed++;
		type(box().editor, text);
	};
	await act(async () => h.respond(draft));
	await frames();
	expect(typed).toBe(1);
}

it("restores the saved draft as it is when nothing was typed", async () => {
	await renderBox();
	await act(async () => h.respond(serverDraft("saved ")));
	await frames();
	expect(boxText()).toBe("saved ");
});

it("keeps text typed as an empty saved draft arrives, and Enter sends it once", async () => {
	const onSend = vi.fn();
	await renderBox(onSend);
	await answerWhileTyping(serverDraft(""), "hello");
	expect(boxText()).toBe("hello");
	expect(sendDisabled()).toBe(false);
	await act(async () => {
		box().dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				bubbles: true,
				cancelable: true,
			}),
		);
	});
	await frames();
	expect(onSend.mock.calls.map(([envelope]) => envelope.text)).toEqual([
		"hello",
	]);
});

it("puts text typed as a saved draft arrives after the saved text", async () => {
	await renderBox();
	await answerWhileTyping(serverDraft("saved "), "hello");
	expect(boxText()).toBe("saved hello");
});

it("keeps text typed as the editor is handed to the composer", async () => {
	h.state.answer = { data: null, isPending: false };
	let typed = 0;
	h.state.onHanded = (ed) => {
		typed++;
		type(ed as Editor, "hello");
	};
	await renderBox();
	expect(typed).toBe(1);
	expect(boxText()).toBe("hello");
});
