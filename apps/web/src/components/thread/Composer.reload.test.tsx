// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A reload: the page's modules start empty, and only what this browser stored is left. */

import type { AskQuestion, PendingAsk } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostOf } from "@/lib/host/session";
import type { ComposerProps } from "./Composer";

const h = vi.hoisted(() => ({
	answer: vi.fn(),
	secret: vi.fn(),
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
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));
vi.mock("@/lib/api/hooks/use-thread-runs-orpc", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAnswerAsk: () => ({ mutate: h.answer, isPending: false }),
	useAnswerSecret: () => ({ mutate: h.secret, isPending: false }),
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
const scope = `thread:${THREAD}` as const;

/** The modules of one page load. */
async function load() {
	vi.resetModules();
	const [box, dock, drafts, kit, helpers] = await Promise.all([
		import("./Composer"),
		import("./composer/AskDock"),
		import("./composer/draft-store"),
		import("./composer/editor/load-kit"),
		import("./composer/editor/test-helpers"),
	]);
	await kit.loadEditorKit();
	return { ...box, ...dock, ...drafts, ...helpers };
}

let app: Awaited<ReturnType<typeof load>>;
let container: HTMLDivElement;
let root: Root;
/** The clock the box's typing window and the card's guard read. */
let clock = 0;

beforeEach(async () => {
	localStorage.clear();
	h.answer.mockClear();
	h.secret.mockClear();
	clock = 100_000;
	vi.spyOn(Date, "now").mockImplementation(() => clock);
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	app = await load();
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

const ask = (over: Partial<PendingAsk>): PendingAsk => ({
	askId: "ask-kept",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "About the deploy",
	openedAt: "2026-11-11T10:00:00.000Z",
	...over,
});

async function render(open: PendingAsk | null) {
	const { Composer, AskDock, settleEditor } = app;
	const props: ComposerProps = {
		state: "ready",
		scope,
		onSend: vi.fn(),
		placeholder: "Reply",
		choice: {
			harness: undefined,
			model: "m",
			effort: null,
			accessLevel: "supervised",
		},
		onChoice: vi.fn(),
		dock: open ? (
			<AskDock asks={[open]} threadId={THREAD} agent="Agent" />
		) : undefined,
	};
	await act(async () => root.render(<Composer {...props} />));
	await settleEditor();
}

const pause = (ms: number) =>
	act(async () => {
		await new Promise((r) => setTimeout(r, ms));
	});

async function reload(open: PendingAsk) {
	await act(async () => root.unmount());
	app = await load();
	root = createRoot(container);
	await render(open);
	await pause(50);
}

const q = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const editor = () => app.getEditor(q("composer-input") as HTMLElement);
const box = () => editor().getText({ blockSeparator: "\n" });
const write = (text: string) =>
	act(async () => {
		editor().commands.insertContent(text);
	});
/** A press past the moment in which it was meant for the question before. */
const press = async (el: Element | null | undefined) => {
	clock += 401;
	await act(async () => {
		(el as HTMLElement).focus();
		(el as HTMLElement).click();
	});
};
const options = () => [
	...(q("ask-dock-question")?.querySelectorAll<HTMLElement>(
		'[data-testid="ask-dock-option"]',
	) ?? []),
];
const pressed = () => options().map((o) => o.getAttribute("aria-pressed"));
const step = () => q("ask-dock-step")?.textContent;
const answers = () => h.answer.mock.calls.map(([sent]) => sent.answer);
/** Types into a React input the way a browser does. */
const type = (input: Element | null | undefined, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const submit = (form: Element | null | undefined) =>
	act(async () => {
		form?.dispatchEvent(
			new Event("submit", { bubbles: true, cancelable: true }),
		);
	});
const everythingStored = () =>
	JSON.stringify(
		Object.fromEntries(
			Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]),
		),
	);

it("opens at the same question with every pick and word back, the box holding its own answer over the saved draft", async () => {
	const three = ask({
		questions: [
			question("env", "Env"),
			question("when", "When", { allowOther: false }),
			question("checks", "Checks", { multiSelect: true }),
		],
	});
	await render(null);
	await write("my draft");
	await pause(400);
	clock += 3_001;
	await render(three);
	await write("eight");
	await press(q("ask-dock-next"));
	await press(options()[1]);
	await press(options()[0]);
	await write("types");
	await pause(400);

	await reload(three);
	expect(step()).toBe("3 of 3");
	expect(pressed()).toEqual(["true", "false"]);
	expect(box()).toBe("types");
	expect(
		JSON.stringify(app.readJournal(hostOf(new QueryClient()), scope)?.doc),
	).toContain('"my draft"');
	expect(
		JSON.stringify(app.readJournal(hostOf(new QueryClient()), scope)?.doc),
	).not.toContain("types");
	await press(q("ask-dock-back"));
	expect(pressed()).toEqual(["false", "true"]);
	expect(box()).toBe("my draft");
	await press(q("ask-dock-back"));
	expect(box()).toBe("eight");
	await press(q("ask-dock-next"));
	await press(q("ask-dock-next"));
	await press(q("ask-dock-submit"));
	expect(answers()).toEqual([
		{
			kind: "question",
			answers: {
				env: { options: [], other: "eight" },
				when: { options: ["when-b"] },
				checks: { options: ["checks-a"], other: "types" },
			},
		},
	]);
});

it("keeps a lone several-pick question's ticks and words", async () => {
	const one = ask({
		questions: [question("env", "Env", { multiSelect: true })],
	});
	await render(one);
	await press(options()[1]);
	await write("eight");

	await reload(one);
	expect(pressed()).toEqual(["false", "true"]);
	expect(box()).toBe("eight");
	await press(q("ask-dock-submit"));
	expect(answers()).toEqual([
		{
			kind: "question",
			answers: { env: { options: ["env-b"], other: "eight" } },
		},
	]);
});

it("keeps what an input form was filled with", async () => {
	const form = ask({
		kind: "input",
		input: {
			schema: {
				type: "object",
				properties: {
					channel: { type: "string", title: "Channel", default: "#general" },
					quiet: { type: "boolean", title: "Quiet" },
				},
			},
		},
	});
	const fields = () => [
		...(q("ask-dock-form")?.querySelectorAll<HTMLInputElement>("input") ?? []),
	];
	await render(form);
	await type(fields()[0], "#ops");
	await act(async () => fields()[1]?.click());

	await reload(form);
	expect(fields().map((i) => [i.value, i.checked])).toEqual([
		["#ops", false],
		["on", true],
	]);
	await submit(q("ask-dock-form"));
	expect(answers()).toEqual([
		{ kind: "input", values: { channel: "#ops", quiet: true } },
	]);
});

it("never stores a secret's value, typed or sent", async () => {
	const secret = ask({
		kind: "secret",
		source: { kind: "tool", tool: "pl_secret_request", requestId: "r-1" },
		title: "GRAFANA_TOKEN",
	});
	const field = () => q("ask-dock-secret") as HTMLInputElement;
	await render(secret);
	await type(field(), "secret-token-val");
	expect(everythingStored()).not.toContain("secret-token-val");
	await submit(field().closest("form"));
	expect(h.secret.mock.calls.map(([sent]) => sent)).toEqual([
		{ id: THREAD, requestId: "ask-kept", value: "secret-token-val" },
	]);
	expect(everythingStored()).not.toContain("secret-token-val");
	await reload(secret);
	expect(field().value).toBe("");
});
