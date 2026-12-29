// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/wire";
import type { Editor } from "@tiptap/react";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComposerProps } from "./Composer";
import { getEditor, getText, typeIn } from "./composer/editor/test-helpers";

// The editor's code is not loaded at mount here: the box starts as the stand-in.
vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: () => null,
}));
vi.mock("@/components/agent/AgentPicker", () => ({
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
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({ mutateAsync: vi.fn(async () => ({ rev: 1 })) }),
}));

/** Holds the created editor back from the composer until `release`, as a slow first frame does. */
const gate: { held: boolean; release: (() => void) | null } = {
	held: false,
	release: null,
};
vi.mock("./composer/editor/kit", async (importOriginal) => {
	const kit = await importOriginal<typeof import("./composer/editor/kit")>();
	return {
		...kit,
		EditorHost: (props: Parameters<typeof kit.EditorHost>[0]) => (
			<kit.EditorHost
				{...props}
				onEditor={(ed) => {
					if (ed && gate.held) gate.release = () => props.onEditor(ed);
					else props.onEditor(ed);
				}}
			/>
		),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	gate.held = false;
	gate.release = null;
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

/** A fresh module graph each time: once loaded, the editor's code makes a new box start without the stand-in. */
async function mountStandIn(
	threadId?: string,
	onSend: ComposerProps["onSend"] = vi.fn(),
) {
	vi.resetModules();
	const { Composer } = await import("./Composer");
	await act(async () =>
		root.render(
			<Composer
				{...(threadId ? { scope: `thread:${threadId}` } : {})}
				state="ready"
				onSend={onSend}
				placeholder="Brief the agent"
				autoFocus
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
}

async function renderStandIn(threadId?: string) {
	await mountStandIn(threadId);
	const { loadEditorKit } = await import("./composer/editor/load-kit");
	const standIn = q("composer-stand-in");
	expect(document.activeElement).toBe(standIn);
	// A key in the focused stand-in starts the editor; it is created, but not yet handed over.
	gate.held = true;
	await act(async () => {
		standIn?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
		await loadEditorKit();
	});
	expect(q("composer-stand-in")).toBeNull();
	expect(gate.release).not.toBeNull();
}

/** Makes the stand-in's text `text`, over `selected` when given, the caret left at `caret`, as a person's keys do. */
const typeStandIn = (
	text: string,
	caret = text.length,
	selected?: [number, number],
) =>
	act(async () => {
		const field = q("composer-stand-in") as HTMLTextAreaElement;
		if (selected) {
			field.setSelectionRange(...selected);
			field.dispatchEvent(new Event("beforeinput", { bubbles: true }));
		}
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, text);
		field.setSelectionRange(caret, caret);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});

const frames = () => act(async () => new Promise((r) => setTimeout(r, 50)));

it("keeps the stand-in's height while the editor has no frame, so the chips don't move under the pointer", async () => {
	await renderStandIn();
	expect(q("composer-editor")?.className).toContain("min-h-13.5");
});

it("a late editor leaves focus where a press moved it before the editor arrived", async () => {
	const chip = document.createElement("button");
	document.body.appendChild(chip);
	await renderStandIn();
	chip.focus();
	await act(async () => gate.release?.());
	await frames();
	expect(q("composer-input")).not.toBeNull();
	expect(document.activeElement).toBe(chip);
	chip.remove();
});

it("a late editor takes the stand-in's dropped focus at once, so a press before the next frame keeps its own", async () => {
	const chip = document.createElement("button");
	document.body.appendChild(chip);
	await renderStandIn();
	expect(document.activeElement).toBe(document.body);
	// Frames run when the test says, so the press lands between the editor's arrival and the next one.
	const queued: FrameRequestCallback[] = [];
	const raf = vi
		.spyOn(window, "requestAnimationFrame")
		.mockImplementation((cb) => queued.push(cb));
	await act(async () => gate.release?.());
	expect(document.activeElement).toBe(q("composer-input"));
	chip.focus();
	await act(async () => {
		for (const cb of queued.splice(0)) cb(performance.now());
	});
	raf.mockRestore();
	expect(document.activeElement).toBe(chip);
	chip.remove();
});

async function renderEditorArriving(
	buildTools?: () => Promise<ReactNode>,
	threadId?: string,
) {
	vi.resetModules();
	const tools = buildTools ? await buildTools() : undefined;
	const { loadEditorKit } = await import("./composer/editor/load-kit");
	await loadEditorKit();
	const { Composer } = await import("./Composer");
	gate.held = true;
	await act(async () =>
		root.render(
			<Composer
				{...(threadId ? { scope: `thread:${threadId}` } : {})}
				state="ready"
				onSend={vi.fn()}
				placeholder="Brief the agent"
				autoFocus
				tools={tools}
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
	expect(gate.release).not.toBeNull();
}

it("a late editor with autoFocus takes focus when focus is on document.body", async () => {
	await renderEditorArriving();
	expect(document.activeElement).toBe(document.body);
	await act(async () => gate.release?.());
	await frames();
	expect(document.activeElement).toBe(q("composer-input"));
});

it.each([
	["replacing the stand-in", () => renderStandIn("t2")],
	[
		"arriving in a box that focuses itself",
		() => renderEditorArriving(undefined, "t2"),
	],
])(
	"after a late editor %s took focus, a quote and a reference land at the caret, not at the end",
	async (_, render) => {
		window.localStorage.clear();
		await render();
		// The host hands the editor over again on a later render; only its arrival is late.
		gate.held = false;
		await act(async () => gate.release?.());
		await frames();
		const box = q("composer-input");
		if (!box) throw new Error("no editor");
		expect(document.activeElement).toBe(box);
		await typeIn(box, "before after");
		const editor = getEditor(box);
		// The arrow keys move the caret without a new focus event.
		await act(async () => {
			editor.commands.setTextSelection("before ".length + 1);
		});
		const { sendQuote, sendReference } = await import("./composer/quote");
		await act(async () => {
			sendQuote("t2", {
				key: "q1",
				quote: {
					source: { threadId: "t2", kind: "transcript" },
					text: "a leaked transaction",
				},
				cut: false,
			});
		});
		await act(async () => {
			editor.commands.setTextSelection("before ".length + 1);
		});
		await act(async () => {
			sendReference("t2", { kind: "pull_request", id: "128", label: "#128" });
		});
		const order: string[] = [];
		editor.state.doc.descendants((n) => {
			if (n.isText) order.push(n.text?.trim() ?? "");
			else if (n.type.name === "chip")
				order.push(n.attrs.quote ? "quote" : "ref");
		});
		expect(order.filter(Boolean)).toEqual(["before", "ref", "quote", "after"]);
	},
);

/** Selects a line of text on the page, outside the box. */
function selectLine() {
	const line = document.createElement("p");
	line.textContent = "PL-RESULT: a leaked transaction holds them";
	document.body.appendChild(line);
	window.getSelection()?.selectAllChildren(line);
	return line;
}

it.each([
	["replacing the stand-in", renderStandIn],
	["arriving in a box that focuses itself", () => renderEditorArriving()],
])(
	"a late editor %s leaves text selected on the page selected, and does not take focus",
	async (_, render) => {
		await render();
		expect(document.activeElement).toBe(document.body);
		const line = selectLine();
		await act(async () => gate.release?.());
		await frames();
		expect(q("composer-input")).not.toBeNull();
		expect(window.getSelection()?.toString()).toBe(line.textContent);
		expect(document.activeElement).toBe(document.body);
		window.getSelection()?.removeAllRanges();
		line.remove();
	},
);

it.each([
	["once the editor arrives", "after"],
	["in the stand-in, before the editor arrives", "before"],
])(
	"a message sent from the stand-in leaves only the words typed after it, %s",
	async (_, when) => {
		let arrive = () => {};
		const arrived = new Promise<void>((done) => {
			arrive = done;
		});
		vi.doMock("./composer/editor/load-kit", async (importOriginal) => {
			const real =
				await importOriginal<typeof import("./composer/editor/load-kit")>();
			return {
				...real,
				loadEditorKit: () => arrived.then(() => real.loadEditorKit()),
			};
		});
		let land = (_: "sent") => {};
		const onSend = vi.fn(
			() =>
				new Promise<"sent">((done) => {
					land = done;
				}),
		);
		try {
			await mountStandIn(undefined, onSend);
			await typeStandIn("check the docs");
			await act(async () => q("composer-send")?.click());
			expect(onSend).toHaveBeenCalledTimes(1);
			if (when === "before") {
				await typeStandIn("check the docs use the replica");
				await act(async () => land("sent"));
			}
			arrive();
			const box = await vi.waitFor(async () => {
				await frames();
				const el = q("composer-input");
				if (!el) throw new Error("no editor");
				return el;
			});
			if (when === "after") {
				await act(async () => {
					const editor = getEditor(box);
					editor.commands.focus("end");
					editor.view.dispatch(editor.state.tr.insertText(" use the replica"));
				});
				await act(async () => land("sent"));
			}
			expect(getText(box)).toBe("use the replica");
		} finally {
			vi.doUnmock("./composer/editor/load-kit");
		}
	},
);

it("words put before a sent message in the stand-in stay, also when they start the same way", async () => {
	vi.doMock("./composer/editor/load-kit", async (importOriginal) => ({
		...(await importOriginal<typeof import("./composer/editor/load-kit")>()),
		loadEditorKit: () => new Promise(() => {}),
	}));
	let land = (_: "sent") => {};
	const onSend = vi.fn(
		() =>
			new Promise<"sent">((done) => {
				land = done;
			}),
	);
	try {
		await mountStandIn(undefined, onSend);
		await typeStandIn("fix");
		await act(async () => q("composer-send")?.click());
		expect(onSend).toHaveBeenCalledTimes(1);
		await typeStandIn("fix tests, then fix", "fix tests, then ".length);
		await act(async () => land("sent"));
		expect((q("composer-stand-in") as HTMLTextAreaElement).value).toBe(
			"fix tests, then fix",
		);
	} finally {
		vi.doUnmock("./composer/editor/load-kit");
	}
});

it.each([
	["other words", "xyz"],
	["words that start the same way", "abc and more"],
])(
	"a sent message replaced in the stand-in with %s keeps the new words once the editor has arrived",
	async (_, words) => {
		let arrive = () => {};
		const arrived = new Promise<void>((done) => {
			arrive = done;
		});
		vi.doMock("./composer/editor/load-kit", async (importOriginal) => {
			const real =
				await importOriginal<typeof import("./composer/editor/load-kit")>();
			return {
				...real,
				loadEditorKit: () => arrived.then(() => real.loadEditorKit()),
			};
		});
		let land = (_: "sent") => {};
		const onSend = vi.fn(
			() =>
				new Promise<"sent">((done) => {
					land = done;
				}),
		);
		try {
			await mountStandIn(undefined, onSend);
			await typeStandIn("abc");
			await act(async () => q("composer-send")?.click());
			expect(onSend).toHaveBeenCalledTimes(1);
			await typeStandIn(words, words.length, [0, 3]);
			arrive();
			const box = await vi.waitFor(async () => {
				await frames();
				const el = q("composer-input");
				if (!el) throw new Error("no editor");
				return el;
			});
			await act(async () => land("sent"));
			expect(getText(box)).toBe(words);
		} finally {
			vi.doUnmock("./composer/editor/load-kit");
		}
	},
);

it("a box that mounts while text on the page is selected leaves it selected, and does not take focus", async () => {
	const line = selectLine();
	await mountStandIn();
	expect(q("composer-stand-in")).not.toBeNull();
	expect(window.getSelection()?.toString()).toBe(line.textContent);
	expect(document.activeElement).toBe(document.body);
	window.getSelection()?.removeAllRanges();
	line.remove();
});

it("a late editor does not take focus from a chip button inside the composer box and keeps its open popup open", async () => {
	let releaseList!: () => void;
	const listPending = new Promise<void>((r) => {
		releaseList = r;
	});
	await renderEditorArriving(async () => {
		vi.doMock("@/components/kit/PickerList", async () => {
			await listPending;
			return vi.importActual<typeof import("@/components/kit/PickerList")>(
				"@/components/kit/PickerList",
			);
		});
		const { Picker } = await import("@/components/kit/Picker");
		return (
			<Picker
				label="Subject"
				options={[{ id: "s1", name: "API" }]}
				value="s1"
				onChange={vi.fn()}
				testId="subject-chip"
			/>
		);
	});

	const chip = q("subject-chip");
	expect(chip).not.toBeNull();
	expect(q("composer-box")?.contains(chip)).toBe(true);
	await act(async () => {
		chip?.focus();
		chip?.click();
		await new Promise((r) => setTimeout(r, 20));
	});
	expect(document.querySelector('[data-float="pop"]')).not.toBeNull();
	expect(document.activeElement).toBe(chip);

	await act(async () => gate.release?.());
	await frames();
	expect(q("composer-input")).not.toBeNull();
	expect(document.activeElement).toBe(chip);
	expect(document.querySelector('[data-float="pop"]')).not.toBeNull();

	releaseList();
});

it("a quote sent while the box is still the stand-in starts the editor and lands in it as a chip", async () => {
	vi.resetModules();
	const { Composer } = await import("./Composer");
	const { quoteOf, sendQuote } = await import("./composer/quote");
	await act(async () =>
		root.render(
			<Composer
				state="ready"
				scope="thread:t1"
				onSend={vi.fn()}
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
	expect(q("composer-stand-in")).not.toBeNull();
	const chip = quoteOf("Turn 241: the pool is full", {
		threadId: "t1",
		kind: "transcript",
	});
	let added = false;
	await act(async () => {
		added = !!chip && sendQuote("t1", chip);
	});
	expect(added).toBe(true);
	await vi.waitFor(() => expect(q("composer-input")).not.toBeNull());
	await frames();
	const box = q("composer-input") as HTMLElement & { editor: Editor };
	const quotes: unknown[] = [];
	box.editor.state.doc.descendants((n) => {
		if (n.type.name === "chip") quotes.push(n.attrs.quote);
	});
	expect(quotes).toEqual([chip?.quote]);
});
