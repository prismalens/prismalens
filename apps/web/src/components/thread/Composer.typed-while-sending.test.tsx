// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Words typed while a send is still on its way. */
import type { HarnessStatus } from "@prismalens/wire";
import type { Editor } from "@tiptap/core";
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
import { Composer, type ComposerProps } from "./Composer";
import { loadEditorKit } from "./composer/editor/load-kit";
import {
	getEditor,
	getText,
	pasteInto,
	settleEditor,
	typeIn,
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
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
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

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/attachments", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/attachments")>()),
	uploadThreadAttachment: upload,
}));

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

const box = () =>
	container.querySelector<HTMLElement>(
		'[data-testid="composer-input"]',
	) as HTMLElement;

/** `\n` starts a paragraph, `\v` is Shift+Enter. Sends `first`, types `more` with the caret at `at`, then lets the send finish as `result`. */
async function typeDuringSend(
	first: Parameters<Editor["commands"]["insertContent"]>[0],
	more: string,
	result: "sent" | "cancelled",
	at: "start" | "end" | number = "end",
) {
	let land = (_: "sent" | "cancelled") => {};
	const onSend = vi.fn(
		() =>
			new Promise<"sent" | "cancelled">((done) => {
				land = done;
			}),
	);
	await render({ onSend });
	const editor = getEditor(box());
	const type = (text: string, place: typeof at) => {
		editor.commands.focus(place);
		for (const [i, line] of text.split("\n").entries()) {
			if (i) editor.commands.splitBlock();
			for (const [n, part] of line.split("\v").entries()) {
				if (n) editor.commands.setHardBreak();
				editor.view.dispatch(editor.state.tr.insertText(part));
			}
		}
	};
	await act(async () => {
		if (typeof first === "string") type(first, "end");
		else editor.commands.insertContent(first);
	});
	await act(async () =>
		container
			.querySelector<HTMLButtonElement>('[data-testid="composer-send"]')
			?.click(),
	);
	expect(onSend).toHaveBeenCalledTimes(1);
	await act(async () => type(more, at));
	await act(async () => land(result));
	await settleEditor();
}

describe("words typed while a send is on its way", () => {
	it("are all the box holds once it is sent", async () => {
		await typeDuringSend("check the docs", "use the replica", "sent");
		expect(getText(box())).toBe("use the replica");
	});

	it("on a new line are all the box holds once it is sent, without the empty line", async () => {
		await typeDuringSend("check the docs", "\nuse the replica", "sent");
		expect(getText(box())).toBe("use the replica");
	});

	it("after Shift+Enter are all the box holds once it is sent, their indent kept", async () => {
		await typeDuringSend("check the docs", " \v  use the replica", "sent");
		expect(getText(box())).toBe("  use the replica");
	});

	it("lose only the space that joined them to the sent words", async () => {
		await typeDuringSend("check the docs", " use the replica", "sent");
		expect(getText(box())).toBe("use the replica");
	});

	it("are all the box holds once a message of several lines is sent", async () => {
		await typeDuringSend("check:\n- docs\n- links", "\nuse\nit", "sent");
		expect(getText(box())).toBe("use\nit");
	});

	it("put before the sent words leave the box as it is", async () => {
		await typeDuringSend("check the docs", "first, ", "sent", "start");
		expect(getText(box())).toBe("first, check the docs");
	});

	it("put before the sent words, and starting the same way, leave the box as it is", async () => {
		await typeDuringSend("fix", "fix tests, then ", "sent", "start");
		expect(getText(box())).toBe("fix tests, then fix");
	});

	it("put after the space the sent words start with leave the box as it is", async () => {
		await typeDuringSend(" fix", "fix", "sent", 2);
		expect(getText(box())).toBe(" fixfix");
	});

	it("put after the chip the sent words start with leave the box as it is, chip and all", async () => {
		const chip = {
			type: "chip",
			attrs: {
				chip: "ref",
				ref: { kind: "pull_request", id: "128", label: "#128" },
			},
		};
		await typeDuringSend(
			[chip, { type: "text", text: " fix" }],
			" fix ",
			"sent",
			2,
		);
		const parts: unknown[] = [];
		getEditor(box()).state.doc.descendants((n) => {
			if (n.isInline) parts.push(n.text ?? n.attrs.ref?.id);
		});
		expect(parts).toEqual(["128", " fix  fix"]);
	});

	it("are all the box holds when a sent file's upload landed before they were typed", async () => {
		let uploaded = (_: { id: string }) => {};
		upload.mockReturnValue(
			new Promise((done) => {
				uploaded = done;
			}),
		);
		let land = (_: "sent") => {};
		const onSend = vi.fn(
			() =>
				new Promise<"sent">((done) => {
					land = done;
				}),
		);
		await render({ onSend, scope: "thread:t1" });
		const editor = getEditor(box());
		const fileIds = () => {
			const ids: unknown[] = [];
			editor.state.doc.descendants((n) => {
				if (n.type.name === "chip") ids.push(n.attrs.id);
			});
			return ids;
		};
		await typeIn(box(), "check the docs ");
		await pasteInto(box(), {
			files: [new File(["x"], "notes.md", { type: "text/markdown" })],
		});
		await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
		await act(async () =>
			container
				.querySelector<HTMLButtonElement>('[data-testid="composer-send"]')
				?.click(),
		);
		await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
		await act(async () => uploaded({ id: "att-1" }));
		expect(fileIds()).toEqual(["att-1"]);
		await act(async () => {
			editor.commands.focus("end");
			editor.view.dispatch(editor.state.tr.insertText("use the replica"));
		});
		await act(async () => land("sent"));
		await settleEditor();
		expect(fileIds()).toEqual([]);
		expect(getText(box())).toBe("use the replica");
	});

	it("stay after the unsent words when the send is refused", async () => {
		await typeDuringSend("check the docs", " and links", "cancelled");
		expect(getText(box())).toBe("check the docs and links");
	});
});
