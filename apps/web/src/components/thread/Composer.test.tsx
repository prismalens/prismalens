// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ACCESS_LEVEL_LINE,
	docParts,
	type HarnessStatus,
	type Quote,
	textDoc,
} from "@prismalens/wire";
import type { Node as PMNode } from "@tiptap/pm/model";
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
import { ratingNotice } from "@/lib/agent-rating";
import type { SendEnvelope } from "@/lib/composer-send";
import { waitForUi } from "@/test/wait-for-ui";
import { Composer, type ComposerProps } from "./Composer";
import { QUEUE_HINT, STEER_HINT } from "./composer/chips";
import { loadEditorKit } from "./composer/editor/load-kit";
import {
	getEditor,
	getJSON,
	getText,
	pasteInto,
	settleEditor,
} from "./composer/editor/test-helpers";
import { sendQuote } from "./composer/quote";

vi.mock("@/components/agent/AgentControl", () => ({
	AgentControl: (p: {
		harness?: { label: string };
		model: string;
		level: string;
		lean?: boolean;
	}) => (
		<span data-testid="agent-control" data-agent={p.harness?.label}>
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

let mockServerDraft: unknown = null;
let mockServerDraftPending = false;
let mockSaveDraft: () => Promise<unknown>;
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
			mutateAsync: () => mockSaveDraft(),
		}),
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	mockServerDraft = null;
	mockServerDraftPending = false;
	mockSaveDraft = async () => ({ rev: 1, generation: 0 });
	localStorage.clear();
	mockReferenceSearch.mockReturnValue({
		data: undefined,
		isFetching: false,
		error: null,
	});
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const agent = (efforts: unknown[] = []) =>
	({
		id: "claude-code",
		label: "Claude Code",
		checked: { outcome: "answers-acp", images: true, efforts },
	}) as unknown as HarnessStatus;

async function render(over: Partial<ComposerProps> = {}) {
	const props: ComposerProps = {
		state: "ready",
		onSend: vi.fn(),
		placeholder: "Ask or describe a change",
		choice: {
			harness: agent(),
			model: "sonnet",
			effort: null,
			accessLevel: "auto-edits",
		},
		onChoice: vi.fn(),
		branch: "prismalens/shop-r1",
		...over,
	};
	await act(async () => root.render(<Composer {...props} />));
	await settleEditor();
	return props;
}

const q = (id: string) => document.body.querySelector(`[data-testid="${id}"]`);

async function type(text: string) {
	const box = q("composer-input") as HTMLElement;
	const editor = getEditor(box);
	await act(async () => {
		const firstP = editor.state.doc.firstChild;
		const chips: PMNode[] = [];
		if (firstP) {
			firstP.forEach((node) => {
				if (node.type.name === "chip") {
					chips.push(node);
				}
			});
		}
		if (!chips.length) {
			editor.commands.clearContent();
			if (text) {
				editor.commands.insertContent(text);
			}
		} else {
			const tr = editor.state.tr;
			const p = editor.state.schema.nodes.paragraph.create(null, [
				...chips.flatMap((c) => [c, editor.state.schema.text(" ")]),
				...(text ? [editor.state.schema.text(text)] : []),
			]);
			tr.replaceWith(0, tr.doc.content.size, p);
			editor.view.dispatch(tr);
		}
	});
	return box;
}

// The editor's code loads after the box paints (#1101 category 12); these tests start with it loaded.
beforeAll(() => loadEditorKit());

describe("the one composer (#1020)", () => {
	it("puts attach, model, access and Send inside the box, and the branch above it", async () => {
		await render();
		const box = q("composer-input")?.closest("form");
		expect(
			box?.querySelector('[data-testid="composer-attach"]'),
		).not.toBeNull();
		expect(box?.querySelector('[data-testid="model-chip"]')?.textContent).toBe(
			"sonnet",
		);
		expect(box?.querySelector('[data-testid="access-chip"]')?.textContent).toBe(
			"auto-edits",
		);
		expect(box?.querySelector('[data-testid="composer-send"]')).not.toBeNull();
		const branch = q("composer-branch");
		expect(branch?.textContent).toContain("prismalens/shop-r1");
		expect(box?.contains(branch)).toBe(false);
		expect(
			(branch?.compareDocumentPosition(box as Node) ?? 0) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("shows Enter and Ctrl+Enter as queue and steer keycaps by Send only while the agent works and the box has words (#1101)", async () => {
		await render({ state: "live", onStop: vi.fn() });
		expect(q("composer-send-keys")).toBeNull();
		await type("check the pool");
		expect(q("composer-key-queue")?.getAttribute("aria-label")).toBe(
			QUEUE_HINT,
		);
		expect(q("composer-key-queue")?.textContent).toBe("↵");
		expect(q("composer-key-steer")?.getAttribute("aria-label")).toBe(
			STEER_HINT,
		);
		expect(q("composer-key-steer")?.textContent).toBe("Ctrl↵");
		expect(q("composer-send-keys")?.querySelector("button")).toBeNull();
		await render({ state: "ready" });
		expect(q("composer-send-keys")).toBeNull();
	});

	it("renders nothing under the box unless it is blocked", async () => {
		await render({ branch: null });
		const shell = q("thread-composer");
		const box = q("composer-input")?.closest("form");
		const wrap = box?.parentElement;
		expect(wrap?.nextElementSibling).toBeNull();
		expect(q("composer-under")).toBeNull();
		await render({ branch: null, blockedReason: "Claude Code is not ready" });
		expect(q("composer-blocked")?.textContent).toBe("Claude Code is not ready");
		expect(shell?.lastElementChild).toBe(q("composer-blocked"));
	});

	it("turns Send into Stop while the agent works, and into Resume on a cut-off run", async () => {
		const onStop = vi.fn();
		await render({ state: "live", onStop });
		expect(q("composer-send")).toBeNull();
		await act(async () => (q("composer-stop") as HTMLButtonElement).click());
		expect(onStop).toHaveBeenCalled();

		const onResume = vi.fn();
		await render({ state: "interrupted", onResume });
		await act(async () => (q("composer-resume") as HTMLButtonElement).click());
		expect(onResume).toHaveBeenCalled();
	});

	it("sends the trimmed text on Enter and clears the box; a refusal keeps it", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend });
		const box = await type("  rename it  ");
		await act(async () =>
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		expect(onSend).toHaveBeenCalledWith(
			{ text: "rename it", attachments: [], quotes: [], references: [] },
			false,
		);
		expect(getText(box)).toBe("");

		const refusing = vi.fn(async () => {
			throw new Error("Run #2 is working; wait");
		});
		await render({ onSend: refusing });
		const again = await type("again");
		await act(async () =>
			again.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		expect(q("composer-refusal")?.textContent).toContain("Run #2 is working");
		expect(getText(again)).toBe("again");
	});

	it("says why a draft was refused, and once when sending is refused for the same reason", async () => {
		const why = "This device can view and answer, not change this.";
		mockSaveDraft = async () => {
			throw Object.assign(new Error(why), { status: 403 });
		};
		await render({
			scope: "thread:view-only",
			onSend: async () => {
				throw new Error(why);
			},
		});
		await type("rename it");
		await waitForUi(() =>
			expect(q("composer-draft-refused")?.textContent).toBe(why),
		);
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(q("composer-refusal")?.textContent).toBe(why);
		expect((container.textContent ?? "").split(why).length - 1).toBe(1);
	});

	it("a refused message keeps its words and files under the reason, and Send again sends them", async () => {
		const why =
			"PrismaLens can't tell whether Claude from before the restart has stopped. If it hasn't, both would change the same files and one could undo the other's work. Send again to go ahead.";
		const onSend = vi
			.fn(async (_env: SendEnvelope, _now: boolean): Promise<"sent"> => "sent")
			.mockRejectedValueOnce(new Error(why));
		await render({
			onSend,
			initialFiles: [new File(["a"], "sent.log", { type: "text/plain" })],
		});
		const box = await type("carry on");
		const files = () =>
			Array.from(
				container.querySelectorAll('[data-testid="composer-file"]'),
			).map((f) => f.textContent);
		const kept = getText(box);
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(q("composer-refusal")?.textContent).toBe(why);
		expect(getText(box)).toBe(kept);
		expect(files()).toEqual([expect.stringContaining("sent.log")]);

		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(onSend).toHaveBeenCalledTimes(2);
		const first = onSend.mock.calls[0]?.[0];
		expect(first?.text.trim()).toBe("carry on");
		expect(first?.attachments.map((a) => a.name)).toEqual(["sent.log"]);
		expect(onSend.mock.calls[1]).toEqual(onSend.mock.calls[0]);
		expect(q("composer-refusal")).toBeNull();
		expect(getText(box).trim()).toBe("");
		expect(files()).toEqual([]);
	});

	it("sends a message of 20,000 characters whole", async () => {
		const onSend = vi.fn(
			(_env: SendEnvelope, _now: boolean) => "sent" as const,
		);
		await render({ onSend });
		const long = "a".repeat(20_000);
		await type(long);
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(onSend.mock.calls.map(([env]) => env.text)).toEqual([long]);
		expect(q("composer-refusal")).toBeNull();
	});

	it("takes an 11th file and sends all eleven", async () => {
		const onSend = vi.fn(
			(_env: SendEnvelope, _now: boolean) => "sent" as const,
		);
		const names = Array.from({ length: 11 }, (_, i) => `f${i + 1}.log`);
		await render({
			onSend,
			initialFiles: names.map(
				(n) => new File(["a"], n, { type: "text/plain" }),
			),
		});
		await type("read these");
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(q("composer-file-refusal")).toBeNull();
		expect(
			onSend.mock.calls.map(([env]) => env.attachments.map((a) => a.name)),
		).toEqual([names]);
	});

	it("folds a paste of 120,000 characters into a chip that expands back whole", async () => {
		await render();
		const box = q("composer-input") as HTMLElement;
		const huge = "c".repeat(120_000);
		await pasteInto(box, { text: huge });
		const chip = q("composer-paste-chip") as HTMLButtonElement;
		await act(async () => chip.click());
		const expand = q("composer-paste-as-text") as HTMLButtonElement;
		expect(expand.disabled).toBe(false);
		await act(async () => expand.click());
		expect(q("composer-paste-chip")).toBeNull();
		expect(getText(box).trimEnd()).toBe(huge);
	});

	it("withholds the box with the reason when nothing can be sent", async () => {
		await render({ blockedReason: "Sign in to Claude Code" });
		expect(q("composer-input")?.getAttribute("aria-disabled")).toBe("true");
		expect(q("composer-blocked")?.textContent).toBe("Sign in to Claude Code");
	});

	it("shows a top row, and a / menu of app actions that Enter runs", async () => {
		const repeat = vi.fn();
		const note = vi.fn();
		const onSend = vi.fn();
		await render({
			onSend,
			top: <div data-testid="top-row">subject</div>,
			slash: [
				{ id: "repeat", label: "Repeat…", run: repeat },
				{ id: "note", label: "Note", run: note },
			],
		});
		expect(q("top-row")).not.toBeNull();
		expect(q("composer-menu")).toBeNull();
		await type("/");
		expect(q("composer-menu")).not.toBeNull();
		const group = q("composer-menu-group");
		expect(group?.getAttribute("data-group")).toBe("Commands");
		expect(
			container.querySelector('[data-ref="command:repeat"]'),
		).not.toBeNull();
		expect(container.querySelector('[data-ref="command:note"]')).not.toBeNull();
		const box = await type("/no");
		expect(container.querySelector('[data-ref="command:repeat"]')).toBeNull();
		expect(container.querySelector('[data-ref="command:note"]')).not.toBeNull();
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(note).toHaveBeenCalledOnce();
		expect(onSend).not.toHaveBeenCalled();
		expect(getText(box)).toBe("");
		await type("/ship it");
		expect(q("composer-menu")).toBeNull();
	});

	it("a typed page action keeps the arguments after it, and a picked one keeps the text around the slash", async () => {
		const note = vi.fn();
		await render({ slash: [{ id: "note", label: "Note", run: note }] });
		const typed = await type("/note check the pool");
		await act(async () => {
			typed.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(note).toHaveBeenCalledTimes(1);
		expect(getText(typed)).toBe("check the pool");

		await type("check the pool\n/no");
		await act(async () => {
			(
				container.querySelector('[data-ref="command:note"]') as HTMLElement
			).click();
		});
		expect(note).toHaveBeenCalledTimes(2);
		const inputEl1 = q("composer-input");
		expect(inputEl1).not.toBeNull();
		expect(getText(inputEl1 as HTMLElement)).toBe("check the pool\n");
	});

	it("runs the typed repeat action while retaining the quote and arguments", async () => {
		const repeat = vi.fn();
		const quote: Quote = {
			source: {
				threadId: "11111111-1111-4111-8111-111111111111",
				kind: "transcript",
			},
			text: "the quoted slice",
		};
		await render({ slash: [{ id: "repeat", label: "Repeat…", run: repeat }] });
		const box = q("composer-input") as HTMLElement;
		await act(async () => {
			getEditor(box).commands.setContent({
				type: "doc",
				content: [
					{
						type: "paragraph",
						content: [
							{ type: "text", text: "/repeat Inspect latency " },
							{ type: "chip", attrs: { chip: "quote", quote, cut: false } },
						],
					},
				],
			});
		});
		await act(async () =>
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		expect(repeat).toHaveBeenCalledOnce();
		expect(getText(box)).toBe("Inspect latency > the quoted slice");
		expect(
			docParts(getJSON(box) as unknown as Parameters<typeof docParts>[0])
				.quotes,
		).toEqual([quote]);
	});

	it("a restored draft keeps the quote the box opened with", async () => {
		mockServerDraft = {
			scope: "new:home",
			rev: 2,
			generation: 0,
			version: 2,
			doc: textDoc("earlier words"),
			text: "earlier words",
			quotes: [],
			references: [],
			choice: {},
			updatedAt: "2026-11-11T10:00:00.000Z",
			attachments: [],
		};
		const quote: Quote = {
			source: {
				threadId: "11111111-1111-4111-8111-111111111111",
				kind: "transcript",
			},
			text: "the quoted slice",
		};
		mockServerDraftPending = true;
		const props = await render({
			scope: "new:home",
			seed: {
				quotes: [{ key: "seed-1", quote, cut: false }],
				references: [],
			},
		});
		mockServerDraftPending = false;
		await act(async () => root.render(<Composer {...props} />));
		await settleEditor();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		const inputEl2 = q("composer-input");
		expect(inputEl2).not.toBeNull();
		expect(getText(inputEl2 as HTMLElement)).toContain("earlier words");
		const chips = Array.from(
			document.body.querySelectorAll('[data-testid="composer-quote"]'),
		);
		expect(chips).toHaveLength(1);
		expect(chips[0]?.textContent).toContain("the quoted slice");
	});

	it("adds a handed-back text after a blank line, keeping the draft's text and quote (#1193)", async () => {
		mockServerDraft = {
			scope: "new:home",
			rev: 2,
			generation: 0,
			version: 2,
			doc: textDoc("earlier words"),
			text: "earlier words",
			quotes: [],
			references: [],
			choice: {},
			updatedAt: "2026-11-11T10:00:00.000Z",
			attachments: [],
		};
		const quote: Quote = {
			source: {
				threadId: "11111111-1111-4111-8111-111111111111",
				kind: "transcript",
			},
			text: "the quoted slice",
		};
		const props = await render({
			scope: "new:home",
			seed: {
				quotes: [{ key: "seed-1", quote, cut: false }],
				references: [],
			},
		});
		await settleEditor();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		await act(async () =>
			root.render(
				<Composer
					{...props}
					outside={[{ id: 1, kind: "text", text: "Use port 8080" }]}
				/>,
			),
		);
		const parts = docParts(
			getJSON(q("composer-input") as HTMLElement) as unknown as Parameters<
				typeof docParts
			>[0],
		);
		expect(parts.text.trim()).toBe("earlier words\n\nUse port 8080");
		expect(parts.quotes.map((c) => c.text)).toEqual(["the quoted slice"]);
	});

	it("a restored draft keeps the line break and the spaces typed while it loaded", async () => {
		mockServerDraft = {
			scope: "new:home",
			rev: 2,
			generation: 0,
			version: 2,
			doc: textDoc("hello"),
			text: "hello",
			quotes: [],
			references: [],
			choice: {},
			updatedAt: "2026-11-11T10:00:00.000Z",
			attachments: [],
		};
		mockServerDraftPending = true;
		const props = await render({ scope: "new:home" });
		const editor = getEditor(q("composer-input") as HTMLElement);
		await act(async () => {
			editor.commands.insertContent([
				{ type: "text", text: " alpha" },
				{ type: "hardBreak" },
				{ type: "text", text: "beta " },
			]);
		});
		mockServerDraftPending = false;
		await act(async () => root.render(<Composer {...props} />));
		await settleEditor();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
		expect(
			getEditor(q("composer-input") as HTMLElement).getJSON().content,
		).toEqual([
			{
				type: "paragraph",
				content: [
					{ type: "text", text: "hello alpha" },
					{ type: "hardBreak" },
					{ type: "text", text: "beta " },
				],
			},
		]);
	});

	it("keeps the typed text in the box when onSend returns deferred or cancelled", async () => {
		const onSendDeferred = vi.fn(() => "deferred" as const);
		await render({ onSend: onSendDeferred });
		const boxDeferred = await type("wait for decision");
		await act(async () => {
			boxDeferred.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSendDeferred).toHaveBeenCalledTimes(1);
		expect(getText(boxDeferred)).toBe("wait for decision");

		const onSendCancelled = vi.fn(() => "cancelled" as const);
		await render({ onSend: onSendCancelled });
		const boxCancelled = await type("drop this send");
		await act(async () => {
			boxCancelled.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSendCancelled).toHaveBeenCalledTimes(1);
		expect(getText(boxCancelled)).toBe("drop this send");
	});

	it("clears the box afterwards when a receipt with result deferred has settled resolve sent", async () => {
		let resolveSettled!: (val: "sent" | "cancelled") => void;
		const settled = new Promise<"sent" | "cancelled">((resolve) => {
			resolveSettled = resolve;
		});
		const onSend = vi.fn(() => ({
			result: "deferred" as const,
			settled,
		}));
		await render({ onSend });
		const box = await type("holding text");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(getText(box)).toBe("holding text");

		await act(async () => {
			resolveSettled("sent");
			await settled;
		});
		expect(getText(box)).toBe("");
	});

	it("refuses a second send of a draft whose deferred decision is pending, then frees it on cancel", async () => {
		let settle!: (val: "sent" | "cancelled") => void;
		const settled = new Promise<"sent" | "cancelled">((resolve) => {
			settle = resolve;
		});
		const onSend = vi.fn(() => ({ result: "deferred" as const, settled }));
		await render({ onSend });
		const box = await type("ask first");
		const enter = () =>
			act(async () => {
				box.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
				);
			});
		await enter();
		await enter();
		expect(onSend).toHaveBeenCalledTimes(1);
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(true);

		await act(async () => {
			settle("cancelled");
			await settled;
		});
		expect(getText(box)).toBe("ask first");
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(false);
	});

	it("locks a deferred draft that has no settled promise until it is edited", async () => {
		const onSend = vi.fn(() => ({ result: "deferred" as const }));
		await render({ onSend });
		const box = await type("hand over");
		const enter = () =>
			act(async () => {
				box.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
				);
			});
		await enter();
		await enter();
		expect(onSend).toHaveBeenCalledTimes(1);
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(true);

		await type("hand over, edited");
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(false);
		await enter();
		expect(onSend).toHaveBeenCalledTimes(2);

		await type("hand over");
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(true);
		await enter();
		expect(onSend).toHaveBeenCalledTimes(2);
	});

	it("clears only the files a deferred send carried, even when the text changed meanwhile", async () => {
		let settle!: (val: "sent" | "cancelled") => void;
		const settled = new Promise<"sent" | "cancelled">((resolve) => {
			settle = resolve;
		});
		const onSend = vi.fn(() => ({ result: "deferred" as const, settled }));
		await render({
			onSend,
			initialFiles: [new File(["a"], "sent.log", { type: "text/plain" })],
		});
		const box = await type("with a log");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		const input = q("composer-file-input") as HTMLInputElement;
		await act(async () => {
			Object.defineProperty(input, "files", {
				configurable: true,
				value: [new File(["b"], "later.log", { type: "text/plain" })],
			});
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await type("something else");
		expect(
			Array.from(
				container.querySelectorAll('[data-testid="composer-file"]'),
			).map((f) => f.textContent),
		).toEqual([
			expect.stringContaining("sent.log"),
			expect.stringContaining("later.log"),
		]);

		await act(async () => {
			settle("sent");
			await settled;
		});
		// The chip added after the send stays inline; the sent one and its space are gone.
		expect(getText(box)).toBe("[later.log] something else");
		expect(
			Array.from(
				container.querySelectorAll('[data-testid="composer-file"]'),
			).map((f) => f.textContent),
		).toEqual([expect.stringContaining("later.log")]);
	});

	it("keeps a replacement file of the same name when a deferred send settles", async () => {
		let settle!: (val: "sent" | "cancelled") => void;
		const settled = new Promise<"sent" | "cancelled">((resolve) => {
			settle = resolve;
		});
		const onSend = vi.fn((_env: SendEnvelope, _now: boolean) => ({
			result: "deferred" as const,
			settled,
		}));
		await render({
			onSend,
			initialFiles: [new File(["a"], "same.log", { type: "text/plain" })],
		});
		const box = q("composer-input") as HTMLElement;
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSend).toHaveBeenCalledTimes(1);
		await act(async () => {
			(q("composer-chip-remove") as HTMLButtonElement).click();
		});
		const input = q("composer-file-input") as HTMLInputElement;
		await act(async () => {
			Object.defineProperty(input, "files", {
				configurable: true,
				value: [new File(["replacement"], "same.log", { type: "text/plain" })],
			});
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});
		expect(getText(box)).toBe(" [same.log] ");

		await act(async () => {
			settle("sent");
			await settled;
		});
		expect(getText(box)).toBe(" [same.log] ");
		expect(
			Array.from(
				container.querySelectorAll('[data-testid="composer-file"]'),
			).map((f) => f.textContent),
		).toEqual([expect.stringContaining("same.log")]);
		// The file the box kept is the replacement, not the one that was sent.
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSend).toHaveBeenCalledTimes(2);
		const kept = (onSend.mock.calls[1]?.[0].attachments ?? []) as File[];
		expect(kept.map((f) => f.name)).toEqual(["same.log"]);
		expect(await Promise.all(kept.map((f) => f.text()))).toEqual([
			"replacement",
		]);
	});

	it("keeps a replacement quote with the same opening line when a deferred send settles", async () => {
		let settle!: (val: "sent" | "cancelled") => void;
		const settled = new Promise<"sent" | "cancelled">((resolve) => {
			settle = resolve;
		});
		const onSend = vi.fn((_env: SendEnvelope, _now: boolean) => ({
			result: "deferred" as const,
			settled,
		}));
		const threadId = "11111111-1111-4111-8111-111111111111";
		const quoteFrom = (source: string, text: string): Quote => ({
			source: { threadId: source, kind: "transcript" },
			text,
		});
		const sent = quoteFrom(
			"22222222-2222-4222-8222-222222222222",
			"Approved\nby alice",
		);
		const replacement = quoteFrom(
			"33333333-3333-4333-8333-333333333333",
			"Approved\nby bob",
		);
		await render({ onSend, scope: `thread:${threadId}` });
		const box = q("composer-input") as HTMLElement;
		const enter = () =>
			act(async () => {
				box.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
				);
			});
		await act(async () => {
			sendQuote(threadId, { key: "sent", quote: sent, cut: false });
		});
		await enter();
		expect(onSend).toHaveBeenCalledTimes(1);
		await act(async () => {
			(q("composer-chip-remove") as HTMLButtonElement).click();
		});
		await act(async () => {
			sendQuote(threadId, { key: "next", quote: replacement, cut: false });
		});
		const chips = () =>
			Array.from(
				container.querySelectorAll('[data-testid="composer-quote"]'),
			).map((c) => c.textContent);
		expect(chips()).toEqual([expect.stringContaining("Approved")]);

		await act(async () => {
			settle("sent");
			await settled;
		});
		expect(chips()).toEqual([expect.stringContaining("Approved")]);
		await enter();
		expect(onSend).toHaveBeenCalledTimes(2);
		expect(onSend.mock.calls.map(([env]) => env.quotes)).toEqual([
			[sent],
			[replacement],
		]);
	});

	it("merges extras into the envelope received by onSend", async () => {
		const q: Quote = {
			source: {
				threadId: "11111111-1111-4111-8111-111111111111",
				kind: "transcript",
			},
			text: "quoted slice",
		};
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend, extras: { draftRev: 2, quotes: [q] } });
		const box = await type("sending with extras");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSend).toHaveBeenCalledWith(
			{
				text: "sending with extras",
				attachments: [],
				quotes: [q],
				references: [],
				draftRev: 2,
			},
			false,
		);
		expect(getText(box)).toBe("");
	});

	it("paste-fold threshold: pasting 1,999 characters leaves the text in the box and adds no composer-paste-chip; pasting 2,001 characters adds one chip reading Pasted text, 1 line and leaves the box empty", async () => {
		await render();
		const box = q("composer-input") as HTMLElement;

		const text1999 = "a".repeat(1999);
		await pasteInto(box, { text: text1999 });
		expect(q("composer-paste-chip")).toBeNull();
		// In happy-dom, standard paste doesn't insert plain text automatically if not folded, so type it
		if (getText(box) !== text1999) {
			await type(text1999);
		}
		expect(q("composer-paste-chip")).toBeNull();
		expect(getText(box)).toBe(text1999);

		await type("");

		const text2001 = "b".repeat(2001);
		await pasteInto(box, { text: text2001 });
		expect(
			docParts(getJSON(box) as unknown as Parameters<typeof docParts>[0]).text,
		).toBe("");
		const chip = q("composer-paste-chip");
		expect(chip).not.toBeNull();
		expect(chip?.textContent).toBe("Pasted text, 1 line");
	});

	it("the paste chip expands on click and Paste as text puts the exact text back in the box and removes the chip", async () => {
		await render();
		const box = q("composer-input") as HTMLElement;
		const longText = "line1\nline2\n".repeat(300);
		await pasteInto(box, { text: longText });
		const chip = q("composer-paste-chip") as HTMLButtonElement;
		expect(chip).not.toBeNull();

		await act(async () => {
			chip.click();
		});

		const pasteAsTextBtn = q("composer-paste-as-text") as HTMLButtonElement;
		expect(pasteAsTextBtn).not.toBeNull();
		await act(async () => {
			pasteAsTextBtn.click();
		});

		expect(q("composer-paste-chip")).toBeNull();
		expect(getText(box).trimEnd()).toBe(longText.trimEnd());
	});

	it("a refused file shows its reason on its chip and is not in the sent envelope attachments", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend });

		const bigFile = new File([new Uint8Array(16)], "too-big.bin", {
			type: "application/octet-stream",
		});
		Object.defineProperty(bigFile, "size", { value: 26 * 1024 * 1024 });

		const input = q("composer-file-input") as HTMLInputElement;
		await act(async () => {
			Object.defineProperty(input, "files", {
				configurable: true,
				value: [bigFile],
			});
			input.dispatchEvent(new Event("change", { bubbles: true }));
		});

		const refusal = q("composer-file-refusal");
		expect(refusal?.textContent).toBe("Over 25 MB");

		const box = await type("ready to send");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});

		expect(onSend).toHaveBeenCalledWith(
			{
				text: "ready to send",
				attachments: [],
				quotes: [],
				references: [],
			},
			false,
		);
	});

	it("with the menu open, ArrowDown then Enter picks the second hit", async () => {
		const hit1 = {
			ref: {
				kind: "pull_request" as const,
				id: "pr-1",
				label: "#1 fix bug",
			},
			source: "app" as const,
			group: "Commands",
			why: "match" as const,
			score: 1,
		};
		const hit2 = {
			ref: {
				kind: "pull_request" as const,
				id: "pr-2",
				label: "#2 add feature",
			},
			source: "app" as const,
			group: "Commands",
			why: "match" as const,
			score: 1,
		};
		mockReferenceSearch.mockReturnValue({
			data: { hits: [hit1, hit2], truncated: false, unavailable: [] },
			isFetching: false,
			error: null,
		});

		await render();
		const box = await type("@pr");
		expect(q("composer-menu")).not.toBeNull();
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
			);
		});
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(
			container.querySelector('[data-ref="pull_request:pr-2"]'),
		).not.toBeNull();
	});

	it("with the menu open, Tab picks the active hit", async () => {
		const hit1 = {
			ref: {
				kind: "pull_request" as const,
				id: "pr-1",
				label: "#1 fix bug",
			},
			source: "app" as const,
			group: "Commands",
			why: "match" as const,
			score: 1,
		};
		mockReferenceSearch.mockReturnValue({
			data: { hits: [hit1], truncated: false, unavailable: [] },
			isFetching: false,
			error: null,
		});

		await render();
		const box = await type("@pr");
		expect(q("composer-menu")).not.toBeNull();
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
			);
		});
		expect(
			container.querySelector('[data-ref="pull_request:pr-1"]'),
		).not.toBeNull();
	});

	it("with the menu open, Escape closes the menu and leaves the @query text in the box", async () => {
		const hit1 = {
			ref: {
				kind: "pull_request" as const,
				id: "pr-1",
				label: "#1 fix bug",
			},
			source: "app" as const,
			group: "Commands",
			why: "match" as const,
			score: 1,
		};
		mockReferenceSearch.mockReturnValue({
			data: { hits: [hit1], truncated: false, unavailable: [] },
			isFetching: false,
			error: null,
		});

		await render();
		const box = await type("@query");
		expect(q("composer-menu")).not.toBeNull();
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(q("composer-menu")).toBeNull();
		expect(getText(box)).toBe("@query");
	});

	it("after Escape dismissed one trigger and the box was cleared, a new trigger at the same spot opens the menu again", async () => {
		mockReferenceSearch.mockReturnValue({
			data: { hits: [], truncated: false, unavailable: [] },
			isFetching: false,
			error: null,
		});
		await render();
		const box = await type("/");
		expect(q("composer-menu")).not.toBeNull();
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(q("composer-menu")).toBeNull();
		await type("");
		await type("@");
		expect(q("composer-menu")?.getAttribute("data-trigger")).toBe("@");
		expect(q("composer-menu-empty")?.textContent).toBe("Nothing recent");
	});

	it("operator rule: typing @sam then more words and pressing Enter sends @sam more words as plain text with references: []", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend });
		await type("@sam ");
		const box = await type("@sam more words");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
		expect(onSend).toHaveBeenCalledWith(
			{
				text: "@sam more words",
				attachments: [],
				quotes: [],
				references: [],
			},
			false,
		);
	});

	it("picking an agent command hit shows composer-command, inputHint placeholder, and sends command with text", async () => {
		const reviewCmd = {
			ref: { kind: "command" as const, id: "agent:review", label: "/review" },
			source: "agent" as const,
			group: "Codex",
			why: "match" as const,
			score: 1,
			inputHint: "focus",
		};
		mockReferenceSearch.mockReturnValue({
			data: { hits: [reviewCmd], truncated: false, unavailable: [] },
			isFetching: false,
			error: null,
		});

		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend });
		let box = await type("/");
		expect(q("composer-menu")).not.toBeNull();

		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});

		expect(q("composer-command")).not.toBeNull();
		expect(q("composer-ghost")?.textContent).toContain("focus");

		box = await type("fix the tests");
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});

		expect(onSend).toHaveBeenCalledWith(
			{
				text: "/review fix the tests",
				attachments: [],
				quotes: [],
				references: [],
			},
			false,
		);
	});
});

describe("the footer's Keep or Compact control (sheet §10)", () => {
	const send = async (box: HTMLElement) =>
		act(async () =>
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);

	it("Compact puts compact: true on the next send only, then reads Keep again", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend, context: { used: 261_000, canCompact: true } });
		const control = q("context-control") as HTMLElement | null;
		expect(control?.textContent).toBe("Keep261k");
		await act(async () => (control as HTMLElement | null)?.click());
		expect((q("context-control") as HTMLElement | null)?.dataset.mode).toBe(
			"compact",
		);
		expect(q("context-control")?.textContent).toBe("Compact261k");

		const box = await type("go on");
		await send(box);
		expect(onSend).toHaveBeenLastCalledWith(
			{
				text: "go on",
				attachments: [],
				quotes: [],
				references: [],
				compact: true,
			},
			false,
		);
		expect((q("context-control") as HTMLElement | null)?.dataset.mode).toBe(
			"keep",
		);

		const next = await type("and again");
		await send(next);
		expect(onSend).toHaveBeenLastCalledWith(
			{ text: "and again", attachments: [], quotes: [], references: [] },
			false,
		);
	});

	it("an agent with no compact command stays on Keep and never sends compact", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend, context: { used: 9_400, canCompact: false } });
		const control = q("context-control") as HTMLElement | null;
		expect(control?.getAttribute("aria-disabled")).toBe("true");
		await act(async () => (control as HTMLElement | null)?.click());
		expect((q("context-control") as HTMLElement | null)?.dataset.mode).toBe(
			"keep",
		);
		const box = await type("hi");
		await send(box);
		expect(onSend).toHaveBeenLastCalledWith(
			{ text: "hi", attachments: [], quotes: [], references: [] },
			false,
		);
	});
});

describe("dropping files on the box (#1101 7, row 13)", () => {
	const drop = async (target: Element, files: File[]) => {
		const event = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", {
			value: { files, types: ["Files"] },
		});
		await act(async () => {
			target.dispatchEvent(event);
		});
		await settleEditor();
		return event;
	};

	it("a file dropped on the box outside the editor becomes a chip, and a program shows its refusal on the chip", async () => {
		await render();
		const box = q("composer-box") as HTMLElement;
		const footer = q("composer-chips") as HTMLElement;
		const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
		const event = await drop(footer, [notes]);
		expect(event.defaultPrevented).toBe(true);
		expect(
			Array.from(box.querySelectorAll('[data-testid="composer-file"]')).map(
				(c) => c.textContent,
			),
		).toEqual([expect.stringContaining("notes.txt")]);
		await drop(footer, [new File(["MZ"], "setup.exe", { type: "" })]);
		expect(q("composer-file-refusal")?.textContent).toBe(
			"Programs can't attach",
		);
	});
});

describe("an empty page's quick question (#1101)", () => {
	it("asks the control for the agent and model alone", async () => {
		await render({ lean: true });
		expect(q("agent-control")?.getAttribute("data-agent")).toBe("Claude Code");
		expect(q("model-chip")?.textContent).toBe("sonnet");
		expect(q("access-chip")).toBeNull();
	});

	it("asks for the whole control in an ordinary box", async () => {
		await render();
		expect(q("access-chip")?.textContent).toBe("auto-edits");
	});
});

describe("a schedule's composer (#1020)", () => {
	it("takes no files when told, and offers Repeat… beside Send with the text", async () => {
		const onRepeat = vi.fn();
		await render({ noFiles: true, onRepeat });
		expect(q("composer-attach")).toBeNull();
		expect((q("composer-repeat") as HTMLButtonElement).disabled).toBe(true);
		await type("  Run the tests  ");
		await act(async () => (q("composer-repeat") as HTMLButtonElement).click());
		expect(onRepeat).toHaveBeenCalledWith("Run the tests");
	});

	it("shows no Repeat… unless the page offers it", async () => {
		await render();
		expect(q("composer-repeat")).toBeNull();
		expect(q("composer-attach")).not.toBeNull();
	});

	it("takes a page's quote and focuses the box at its end, unsent (#1025)", async () => {
		const onSend = vi.fn();
		const quote = `> Sub-agent "Check deploys": List deploys${"\n\n"}`;
		await render({ onSend, text: quote, onText: vi.fn(), focusSignal: 1 });
		const box = q("composer-input") as HTMLElement;
		const editor = getEditor(box);
		expect(getText(box).trim()).toBe(quote.trim());
		expect(document.activeElement).toBe(box);
		expect(editor.isFocused).toBe(true);
		expect(onSend).not.toHaveBeenCalled();
	});

	it("Shift+Tab picks the next permission level and says its name; the box still says how to move focus back (#1101)", async () => {
		const props = await render();
		const box = q("composer-input") as HTMLElement;
		await act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		expect(props.onChoice).toHaveBeenCalledWith({
			accessLevel: "auto",
		});
		expect(q("composer-hint")?.textContent).toBe("Permission: Auto");
		const described = box.getAttribute("aria-describedby") ?? "";
		expect(document.getElementById(described)?.textContent).toBe(
			"Shift+Tab changes the permission level. Esc, then Shift+Tab to move focus back.",
		);
	});

	it("Shift+Tab wraps past the last permission level to the first", async () => {
		const props = await render({
			choice: {
				harness: {
					id: "antigravity",
					label: "Antigravity",
					checked: {
						outcome: "answers-acp",
						images: true,
						efforts: [],
						modes: [
							{ id: "default", name: "default" },
							{ id: "auto", name: "Auto" },
						],
					},
				} as unknown as HarnessStatus,
				model: "sonnet",
				effort: null,
				accessLevel: "full-access",
			},
		});
		await act(async () => {
			q("composer-input")?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		expect(props.onChoice).toHaveBeenCalledExactlyOnceWith({
			accessLevel: "supervised",
		});
		expect(q("composer-hint")?.textContent).toBe("Permission: Ask always");
	});
});

describe("composer-box focus outline", () => {
	it("renders composer-box with raised and a 2px focus outline instead of a focus-within ring", async () => {
		await render();
		const classes = (q("composer-box") as HTMLElement).className.split(/\s+/);
		expect(classes).toContain("raised");
		expect(classes).toContain("focus-within:outline-2");
		expect(classes).toContain("focus-within:outline-focus");
		expect(classes.filter((c) => c.includes("focus-within:ring-"))).toEqual([]);
	});
});

describe("an agent's rating at send time", () => {
	const rated = (rating: "broken" | "graceful") =>
		({
			id: "opencode",
			label: "OpenCode",
			checked: { outcome: "answers-acp", images: true, efforts: [] },
			readiness: {
				rating: {
					rating,
					component: "opencode",
					version: "2.5.1",
					note: "cancel never returns",
				},
			},
		}) as unknown as HarnessStatus;
	const withRating = (rating: "broken" | "graceful") => ({
		choice: {
			harness: rated(rating),
			model: "sonnet",
			effort: null,
			accessLevel: "auto-edits" as const,
		},
	});
	const enter = (box: HTMLElement) =>
		act(async () => {
			box.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
		});
	const runAnyway = () =>
		Array.from(document.body.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Run anyway",
		) as HTMLButtonElement | undefined;

	it("a broken agent states why and does not send on Enter or Send", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({ onSend, ...withRating("broken") });
		const box = await type("fix it");
		expect(document.body.textContent).toContain(
			"OpenCode 2.5.1 doesn't work with PrismaLens: cancel never returns.",
		);
		await enter(box);
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(onSend).not.toHaveBeenCalled();
		expect(getText(box)).toBe("fix it");
	});

	it("Run anyway sends once with acceptRating, and the next send is blocked again", async () => {
		const onSend = vi.fn(
			(_env: SendEnvelope, _now: boolean) => "sent" as const,
		);
		await render({ onSend, ...withRating("broken") });
		const box = await type("fix it");
		expect(runAnyway()?.disabled).toBe(false);
		await act(async () => runAnyway()?.click());
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(onSend).toHaveBeenCalledWith(
			{
				text: "fix it",
				attachments: [],
				quotes: [],
				references: [],
				acceptRating: true,
			},
			false,
		);
		await type("again");
		await enter(box);
		expect(onSend).toHaveBeenCalledTimes(1);
	});

	const fixedAgent = {
		...rated("broken"),
		readiness: {
			rating: {
				rating: "broken",
				fixed: true,
				component: "opencode",
				version: "2.6.6",
				note: "it can't hold your permission level yet. Use OpenCode 1.19, or PrismaLens's copy in Settings → Agents → OpenCode",
			},
		},
	} as unknown as HarnessStatus;

	it("a fixed broken rating states why, offers no Run anyway and keeps Send disabled", async () => {
		const onSend = vi.fn(() => "sent" as const);
		await render({
			onSend,
			choice: {
				harness: fixedAgent,
				model: "sonnet",
				effort: null,
				accessLevel: "auto-edits",
			},
		});
		const box = await type("fix it");
		expect(document.body.textContent).toContain(
			"OpenCode 2.6.6 doesn't work with PrismaLens: it can't hold your permission level yet. Use OpenCode 1.19, or PrismaLens's copy in Settings → Agents → OpenCode.",
		);
		expect(runAnyway()).toBeUndefined();
		expect((q("composer-send") as HTMLButtonElement).disabled).toBe(true);
		await enter(box);
		await act(async () => (q("composer-send") as HTMLButtonElement).click());
		expect(onSend).not.toHaveBeenCalled();
		expect(getText(box)).toBe("fix it");
	});

	it("ratingNotice says whether a broken rating is fixed", () => {
		expect(ratingNotice(fixedAgent)).toStrictEqual({
			broken: true,
			fixed: true,
			text: "OpenCode 2.6.6 doesn't work with PrismaLens: it can't hold your permission level yet. Use OpenCode 1.19, or PrismaLens's copy in Settings → Agents → OpenCode.",
		});
		expect(ratingNotice(rated("broken"))).toStrictEqual({
			broken: true,
			fixed: false,
			text: "OpenCode 2.5.1 doesn't work with PrismaLens: cancel never returns.",
		});
	});

	it("a graceful agent states its limits and sends normally without acceptRating", async () => {
		const onSend = vi.fn(
			(_env: SendEnvelope, _now: boolean) => "sent" as const,
		);
		await render({ onSend, ...withRating("graceful") });
		const box = await type("fix it");
		expect(document.body.textContent).toContain(
			"OpenCode 2.5.1 has limited support in PrismaLens: cancel never returns.",
		);
		expect(runAnyway()).toBeUndefined();
		await enter(box);
		expect(onSend).toHaveBeenCalledTimes(1);
		expect(onSend).toHaveBeenCalledWith(
			{ text: "fix it", attachments: [], quotes: [], references: [] },
			false,
		);
		expect("acceptRating" in (onSend.mock.calls[0]?.[0] ?? {})).toBe(false);
	});
});
