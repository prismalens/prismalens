// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The send button and its keys where messages can wait. */
import { type HarnessStatus, textDoc } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { type LineMoment, sendWords } from "@/lib/line-words";
import { Composer, type ComposerLine, type ComposerProps } from "./Composer";
import { loadEditorKit } from "./composer/editor/load-kit";
import {
	getEditor,
	getText,
	settleEditor,
} from "./composer/editor/test-helpers";

vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: (p: { model: string; level: string; lean?: boolean }) => (
		<span data-testid="agent-control">
			<span data-testid="model-chip">{p.model}</span>
			{!p.lean && <span data-testid="access-chip">{p.level}</span>}
		</span>
	),
}));
vi.mock("@/components/agent/AgentPicker", () => ({
	useAgentChoice: () => ({ axes: { accessLevels: {} } }),
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));
// What a hint with a key says beside its label is kept where a case can read it.
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({
		children,
		meta,
		keys,
	}: {
		children: ReactNode;
		meta?: string;
		keys?: string[];
	}) => (
		<>
			{children}
			{meta && keys?.[0] === "Enter" && (
				<i hidden data-testid="send-hint">
					{meta}
				</i>
			)}
		</>
	),
}));

const mockReferenceSearch = vi.fn(
	(
		_input?: unknown,
	): {
		data: unknown;
		isFetching: boolean;
		error: unknown;
	} => ({
		data: undefined,
		isFetching: false,
		error: null,
	}),
);

vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@/lib/api/hooks/use-references-orpc")
		>();
	return {
		...actual,
		useReferenceSearch: (input: unknown) => mockReferenceSearch(input),
		useReferenceUse: () => ({ mutate: vi.fn() }),
		useResolveLinks: () => ({ mutate: vi.fn() }),
	};
});

let mockServerDraft: unknown = null;
let mockServerDraftPending = false;
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>();
	return {
		...actual,
		fetchServerDraft: async () => null,
		useServerDraft: () => ({
			data: mockServerDraft,
			isPending: mockServerDraftPending,
		}),
		useSaveDraft: () => ({
			mutateAsync: vi.fn(async () => ({ rev: 1, generation: 0 })),
		}),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeAll(() => loadEditorKit());

beforeEach(() => {
	mockServerDraft = null;
	mockServerDraftPending = false;
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

const agent = {
	id: "claude-code",
	label: "Claude Code",
	checked: { outcome: "answers-acp", images: true, efforts: [] },
} as unknown as HarnessStatus;

async function render(over: Partial<ComposerProps> = {}) {
	const props: ComposerProps = {
		state: "ready",
		onSend: vi.fn(() => "sent" as const),
		placeholder: "Ask or describe a change",
		choice: {
			harness: agent,
			model: "sonnet",
			effort: null,
			accessLevel: "auto-edits",
		},
		onChoice: vi.fn(),
		branch: null,
		...over,
	};
	await act(async () => root.render(<Composer {...props} />));
	await settleEditor();
	return props;
}

const q = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const box = () => q("composer-input") as HTMLElement;

async function type(text: string) {
	const editor = getEditor(box());
	await act(async () => {
		editor.commands.clearContent(true);
		if (text) editor.commands.insertContent(text);
	});
}

const enter = (init: KeyboardEventInit = {}) =>
	act(async () => {
		box().dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	});
const click = (init: MouseEventInit = {}) =>
	act(async () => {
		q("composer-send")?.dispatchEvent(
			new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
		);
	});
const nows = (onSend: ComposerProps["onSend"]) =>
	vi.mocked(onSend).mock.calls.map((c) => c[1]);

const queue = (over: Partial<ComposerLine> = {}): ComposerLine => ({
	face: "queue",
	...sendWords("working", "Claude"),
	...over,
});

describe("the send button's face", () => {
	it.each<[ComposerLine["face"], string]>([
		["send", "Send"],
		["queue", "Add to queue"],
		["save", "Save"],
	])("is an icon named for %s", async (face, name) => {
		await render({ line: { face } });
		await type("check the pool");
		const button = q("composer-send");
		expect(button?.getAttribute("aria-label")).toBe(name);
		expect(button?.dataset.face).toBe(face);
		expect(button?.textContent).toBe("");
		expect(button?.querySelectorAll("svg")).toHaveLength(1);
	});

	it.each<[LineMoment, string]>([
		["working", "stops the current work, then sends"],
		["asking", "puts it first, after your answer"],
		["held", "sends only this one now"],
		["limit", "tries Claude now"],
		["free", "sends now"],
	])(
		"says on Send what the keys do at %s, and writes nothing in the box",
		async (moment, now) => {
			await render({ line: queue(sendWords(moment, "Claude")) });
			await type("check the pool");
			expect(q("send-hint")?.textContent).toBe(
				`Enter adds to the queue. Ctrl+Enter ${now}`,
			);
			expect(q("composer-note")).toBeNull();
		},
	);

	it("says nothing about Enter where Send is Send", async () => {
		await render({ line: { face: "send" } });
		await type("check the pool");
		expect(q("send-hint")).toBeNull();
	});
});

describe("sending now", () => {
	it.each<[string, () => Promise<void>, boolean]>([
		["Enter", () => enter(), false],
		["Ctrl+Enter", () => enter({ ctrlKey: true }), true],
		["a click", () => click(), false],
		["Ctrl+click", () => click({ ctrlKey: true }), true],
	])("with %s sends with now set to match", async (_how, press, now) => {
		const { onSend } = await render({ line: queue(), state: "live" });
		await type("check the pool");

		await press();

		expect(nows(onSend)).toEqual([now]);
	});

	it("is what the held button's menu offers", async () => {
		const { onSend } = await render({ line: queue() });
		await type("check the pool");
		await act(async () => {
			q("composer-send")?.dispatchEvent(
				new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
			);
		});
		const items = [
			...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		];
		expect(items.map((i) => i.textContent)).toEqual([
			"Stops the current work, then sends",
		]);

		await act(async () => items[0]?.click());

		expect(nows(onSend)).toEqual([true]);
	});
});

describe("Ctrl+Enter in an empty box", () => {
	async function lined(over: Partial<ComposerLine> = {}) {
		const onEmptyNow = vi.fn();
		const props = await render({ line: queue({ onEmptyNow, ...over }) });
		return { onEmptyNow, onSend: props.onSend };
	}

	it("sends the waiting message, not a new one", async () => {
		const { onEmptyNow, onSend } = await lined();

		await enter({ ctrlKey: true });

		expect(onEmptyNow).toHaveBeenCalledTimes(1);
		expect(onSend).not.toHaveBeenCalled();
	});

	it("does nothing while the key is held down", async () => {
		const { onEmptyNow, onSend } = await lined();

		await enter({ ctrlKey: true, repeat: true });

		expect(onEmptyNow).not.toHaveBeenCalled();
		expect(onSend).not.toHaveBeenCalled();
	});

	it("does nothing for a second after the box empties, and then sends", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		const { onEmptyNow } = await lined();
		await type("check the pool");
		await type("");
		expect(getText(box())).toBe("");

		clock.mockReturnValue(1_000_999);
		await enter({ ctrlKey: true });
		expect(onEmptyNow).not.toHaveBeenCalled();

		clock.mockReturnValue(1_001_000);
		await enter({ ctrlKey: true });
		expect(onEmptyNow).toHaveBeenCalledTimes(1);
	});

	it("does nothing with no row to send", async () => {
		const { onSend } = await render({ line: queue() });

		await enter({ ctrlKey: true });

		expect(onSend).not.toHaveBeenCalled();
	});
});

describe("while a waiting message is edited", () => {
	const field = () => q("edit-input") as HTMLElement;
	const edit = () => ({
		doc: textDoc("the waiting words"),
		uploads: new Map(),
		onChange: vi.fn(),
		onCancel: vi.fn(),
	});

	it("opens with the message's words and reports what is typed", async () => {
		const editing = edit();
		await render({ line: { face: "save" }, editing });
		expect(getText(field())).toBe("the waiting words");

		await act(async () => {
			getEditor(field()).commands.clearContent(true);
			getEditor(field()).commands.insertContent("new words");
		});

		expect(editing.onChange.mock.calls.at(-1)?.[0].text).toBe("new words");
	});

	it("draws the field alone: no message box, Send or Stop", async () => {
		await render({
			state: "live",
			onStop: vi.fn(),
			line: { face: "save" },
			editing: edit(),
		});

		expect(
			[
				"message-editor",
				"edit-input",
				"composer-input",
				"composer-box",
				"composer-send",
				"composer-stop",
			].map((id) => !!q(id)),
		).toEqual([true, true, false, false, false, false]);
	});

	it("cancels on Escape and never stops the turn", async () => {
		const editing = edit();
		const onStop = vi.fn();
		await render({ state: "live", onStop, line: { face: "save" }, editing });

		await act(async () => {
			field().dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			);
		});

		expect(editing.onCancel).toHaveBeenCalledTimes(1);
		expect(onStop).not.toHaveBeenCalled();
	});

	it.each<[string, KeyboardEventInit, boolean]>([
		["Enter", {}, false],
		["Ctrl+Enter", { ctrlKey: true }, true],
	])("saves on %s", async (_how, init, now) => {
		const { onSend } = await render({
			line: { face: "save", nowLabel: "Save and send now" },
			editing: edit(),
		});

		await act(async () => {
			field().dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					bubbles: true,
					cancelable: true,
					...init,
				}),
			);
		});

		expect(vi.mocked(onSend).mock.calls.map((c) => [c[0].text, c[1]])).toEqual([
			["the waiting words", now],
		]);
	});
});
