// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AskQuestion, PendingAsk } from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Composer, type ComposerProps } from "./Composer";
import { AskDock } from "./composer/AskDock";
import { readJournal } from "./composer/draft-store";
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";

const h = vi.hoisted(() => ({
	answer: vi.fn(),
	save: vi.fn(async (_: unknown) => ({ rev: 1, generation: 0 })),
}));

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
vi.mock("@/lib/api/hooks/use-previews-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	usePreview: (id: string) => id === "sideways-questions",
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAnswerAsk: () => ({ mutate: h.answer, isPending: false }),
	useAnswerSecret: () => ({ mutate: vi.fn(), isPending: false }),
	useCompactThread: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useReferenceSearch: () => ({
		data: undefined,
		isFetching: false,
		error: null,
	}),
	useReferenceUse: () => ({ mutate: vi.fn() }),
	useResolveLinks: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	fetchServerDraft: async () => null,
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({ mutateAsync: h.save }),
}));
vi.mock("@/lib/attachments", async (importOriginal) => ({
	...(await importOriginal<object>()),
	uploadThreadAttachment: vi.fn(async () => ({
		id: "00000000-0000-4000-8000-0000000000f1",
	})),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const THREAD = "00000000-0000-4000-8000-000000000001";

let container: HTMLDivElement;
let root: Root;
/** The clock the box's typing window and the card's guard read. */
let clock = 0;
let made = 0;
let scope: `thread:${string}`;

beforeAll(() => loadEditorKit());

beforeEach(() => {
	localStorage.clear();
	h.answer.mockClear();
	h.save.mockClear();
	clock = 100_000;
	made += 1;
	scope = `thread:own-${made}`;
	vi.spyOn(Date, "now").mockImplementation(() => clock);
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.restoreAllMocks();
});

const question = (
	id: string,
	prompt: string,
	over: Partial<AskQuestion> = {},
): AskQuestion => ({
	id,
	prompt,
	multiSelect: false,
	allowOther: true,
	options: [
		{ id: `${id}-a`, label: `${prompt} A` },
		{ id: `${id}-b`, label: `${prompt} B` },
	],
	...over,
});

/** A request of its own: what is typed and ticked is kept by ask id. */
const request = (...questions: AskQuestion[]): PendingAsk => ({
	askId: `own-ask-${made}`,
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "About the deploy",
	openedAt: "2026-11-11T10:00:00.000Z",
	questions,
});

const three = () =>
	request(
		question("env", "Env"),
		question("when", "When", { allowOther: false }),
		question("checks", "Checks", { multiSelect: true }),
	);

async function render(
	ask: PendingAsk | null,
	over: Partial<ComposerProps> = {},
) {
	await act(async () =>
		root.render(
			<Composer
				state="ready"
				scope={scope}
				onSend={vi.fn()}
				placeholder="Reply"
				choice={{
					harness: undefined,
					model: "m",
					effort: null,
					accessLevel: "supervised",
				}}
				onChoice={vi.fn()}
				dock={
					ask ? (
						<AskDock asks={[ask]} threadId={THREAD} agent="Agent" />
					) : undefined
				}
				{...over}
			/>,
		),
	);
	await settleEditor();
}

const q = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const editor = () => getEditor(q("composer-input") as HTMLElement);
const box = () => editor().getText({ blockSeparator: "\n" });
const send = () => q("composer-send")?.getAttribute("aria-label") ?? null;
const write = (text: string) =>
	act(async () => {
		editor().commands.insertContent(text);
	});
const pause = (ms: number) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});
/** A press past the moment in which it was meant for the question before. */
const press = async (el: Element | null | undefined) => {
	clock += 401;
	await act(async () => {
		// A pointer press moves focus to its button.
		(el as HTMLElement).focus();
		(el as HTMLElement).click();
	});
};
const option = (label: string) =>
	[
		...(q("ask-dock-question")?.querySelectorAll(
			'[data-testid="ask-dock-option"]',
		) ?? []),
	].find((o) => o.textContent?.includes(label));
const pressed = () =>
	[
		...(q("ask-dock-question")?.querySelectorAll(
			'[data-testid="ask-dock-option"]',
		) ?? []),
	].map((o) => o.getAttribute("aria-pressed"));
const step = () => q("ask-dock-step")?.textContent;
const key = async (name: string) => {
	clock += 401;
	await act(async () => {
		editor().view.dom.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name,
				bubbles: true,
				cancelable: true,
			}),
		);
	});
};
const answers = () => h.answer.mock.calls.map(([sent]) => sent.answer.answers);
const show = () => q("ask-dock-hidden")?.querySelector("button");

/** A message draft in the box, saved, and the person gone quiet. */
async function drafted(text = "my draft") {
	await render(null);
	await write(text);
	await pause(400);
	clock += 3_001;
}
const savedText = () =>
	JSON.stringify(readJournal(scope)?.doc ?? h.save.mock.calls.at(-1)?.[0]);

it("sets the draft aside for the own answer, and never saves over it", async () => {
	await drafted();
	await render(request(question("env", "Env")));
	expect(box()).toBe("");
	await write("eight");
	await pause(400);
	expect(box()).toBe("eight");
	expect(savedText()).toContain('"my draft"');
	expect(savedText()).not.toContain("eight");
	expect(JSON.stringify(h.save.mock.calls)).not.toContain("eight");
});

it("still has the draft after a remount while answering", async () => {
	const ask = request(question("env", "Env"));
	await drafted();
	await render(ask);
	await write("eight");
	await pause(400);
	await act(async () => root.unmount());
	root = createRoot(container);
	await render(ask);
	await pause(50);
	expect(box()).toBe("eight");
	await press(q("ask-dock-reply"));
	expect(box()).toBe("my draft");
});

it("gives the draft back while folded, and the words back on Show", async () => {
	await drafted();
	await render(request(question("env", "Env")));
	await write("eight");
	await press(q("ask-dock-reply"));
	expect(box()).toBe("my draft");
	await press(show());
	expect(box()).toBe("eight");
});

it("gives the draft back once the ask is answered", async () => {
	const ask = request(question("env", "Env"));
	await drafted();
	await render(ask);
	await write("eight");
	await key("Enter");
	expect(answers()).toEqual([{ env: { options: [], other: "eight" } }]);
	await render(null);
	expect(box()).toBe("my draft");
});

it("keeps each question's words with it, and gives the draft back over one that takes none", async () => {
	await drafted();
	await render(three());
	await write("eight");
	await key("Enter");
	expect(step()).toBe("2 of 3");
	expect(box()).toBe("my draft");
	await press(q("ask-dock-next"));
	expect(step()).toBe("3 of 3");
	expect(box()).toBe("");
	await write("types");
	await press(q("ask-dock-back"));
	await press(q("ask-dock-back"));
	expect(box()).toBe("eight");
	await press(q("ask-dock-next"));
	await press(q("ask-dock-next"));
	expect(box()).toBe("types");
});

it("lets words win over a tick on a single choice, a pick drop the words, and a several-pick keep both", async () => {
	await render(three());
	await press(option("Env A"));
	await press(q("ask-dock-back"));
	expect(pressed()).toEqual(["true", "false"]);
	await write("eight");
	expect(pressed()).toEqual(["false", "false"]);
	await press(option("Env B"));
	expect(step()).toBe("2 of 3");
	await press(q("ask-dock-back"));
	expect(box()).toBe("");
	expect(pressed()).toEqual(["false", "true"]);
	await write("nine");
	await press(q("ask-dock-next"));
	await press(option("When A"));
	await press(option("Checks A"));
	await write("types");
	expect(pressed()).toEqual(["true", "false"]);
	await press(q("ask-dock-submit"));
	expect(answers()).toEqual([
		{
			env: { options: [], other: "nine" },
			when: { options: ["when-a"] },
			checks: { options: ["checks-a"], other: "types" },
		},
	]);
});

it.each([
	["a tick", () => press(option("Env A")), { options: ["env-a"] }],
	["typed words", () => write("eight"), { options: [], other: "eight" }],
])(
	"a lone several-pick question keeps Send off until there is %s, then sends it",
	async (_case, give, sent) => {
		await render(request(question("env", "Env", { multiSelect: true })));
		const card = () => q("ask-dock-submit") as HTMLButtonElement;
		expect([card().textContent, card().disabled]).toEqual(["Send", true]);
		await give();
		expect(card().disabled).toBe(false);
		await press(card());
		expect(answers()).toEqual([{ env: sent }]);
	},
);

it("sends a lone one-pick question's typed answer from the card's own Send, the box having none while the agent is live", async () => {
	await render(request(question("env", "Env")), {
		state: "live",
		onStop: vi.fn(),
	});
	const card = () => q("ask-dock-submit") as HTMLButtonElement | null;
	expect(card()?.disabled).toBe(true);
	await write("eight");
	expect(card()?.disabled).toBe(false);
	expect(send()).toBeNull();
	await press(card());
	expect(answers()).toEqual([{ env: { options: [], other: "eight" } }]);
});

it("names the box's Send for the answer while the agent is not live", async () => {
	await render(request(question("env", "Env")));
	await write("eight");
	expect(send()).toBe("Send answer");
	await press(q("composer-send"));
	expect(answers()).toEqual([{ env: { options: [], other: "eight" } }]);
});

it("sends nothing while a required question is open, and brings the first such one on screen", async () => {
	await render(
		request(
			question("env", "Env", { required: true }),
			question("when", "When", { required: true }),
			question("checks", "Checks"),
		),
	);
	const next = () => q("ask-dock-next") as HTMLButtonElement;
	expect(next().disabled).toBe(false);
	await press(next());
	expect(next().disabled).toBe(false);
	await press(next());
	const last = q("ask-dock-submit") as HTMLButtonElement;
	expect(last.disabled).toBe(false);
	await press(last);
	expect(step()).toBe("1 of 3");
	expect(h.answer).not.toHaveBeenCalled();
});

/** The person is mid-message: the cursor is in the box and a key was just pressed. */
async function writing() {
	await render(null);
	await act(async () => editor().view.focus());
	await key("a");
	await write("half a thought");
	clock += 2_000;
}

it.each([
	[
		"folding and Show",
		async () => {
			await press(q("ask-dock-reply"));
			await press(show());
		},
		async () => {},
	],
	[
		"moving between questions",
		() => press(q("ask-dock-next")),
		() => press(q("ask-dock-back")),
	],
])(
	"leaves a message being typed in the box as the question arrives, and hands the box to the card on %s",
	async (_case, away, back) => {
		await writing();
		await render(request(question("env", "Env"), question("more", "More")));
		expect(box()).toBe("half a thought");
		await away();
		await back();
		expect(box()).toBe("");
		await press(q("ask-dock-reply"));
		expect(box()).toBe("half a thought");
	},
);

const chip = (attrs: object, at: "start" | "end") => () =>
	act(async () => {
		editor().commands.focus(at);
		editor().commands.insertContent({ type: "chip", attrs });
	});

it.each([
	[
		"an attached file",
		"file",
		() =>
			act(async () => {
				const input = q("composer-file-input") as HTMLInputElement;
				Object.defineProperty(input, "files", {
					value: [new File(["x"], "trace.log", { type: "text/plain" })],
					configurable: true,
				});
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}),
	],
	[
		"a quote chip",
		"quote",
		chip(
			{
				chip: "quote",
				quote: {
					source: { threadId: THREAD, kind: "transcript" },
					text: "the line",
				},
				cut: false,
			},
			"end",
		),
	],
	[
		"a command chip",
		"command",
		// A command leads the box, as the slash menu puts it.
		chip(
			{ chip: "command", name: "ask", source: "app", group: "General" },
			"start",
		),
	],
])(
	"turns the box back into a message after %s, a command leading the draft and anything else behind it, and drops the question's words",
	async (_case, kind, add) => {
		await drafted();
		await render(request(question("env", "Env")));
		await write("eight");
		await add();
		await settleEditor();
		type Node = { text?: string; attrs?: { chip: string } };
		const { content } = editor().getJSON() as {
			content: { content?: Node[] }[];
		};
		const parts = content.map((p) =>
			p.content?.map((n) => n.text ?? n.attrs?.chip).filter((t) => t !== " "),
		);
		expect(parts).toEqual(
			// A command runs only from the head of a message.
			kind === "command"
				? [[kind, "eight"], ["my draft"]]
				: [["my draft"], ["eight", kind]],
		);
		expect((q("ask-dock-submit") as HTMLButtonElement).disabled).toBe(true);
	},
);
