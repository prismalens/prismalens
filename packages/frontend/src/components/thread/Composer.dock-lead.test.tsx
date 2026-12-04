// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus, PendingAsk } from "@prismalens/contracts";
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
import { AskDock } from "./composer/AskDock";
import { loadEditorKit } from "./composer/editor/load-kit";
import { getEditor, settleEditor } from "./composer/editor/test-helpers";

vi.mock("@/components/agent/AgentPicker", () => ({
	ModelChip: ({ model }: { model: string }) => (
		<span data-testid="model-chip">{model}</span>
	),
	EffortChip: () => <span data-testid="effort-chip" />,
	ModeChip: ({ level }: { level: string }) => (
		<span data-testid="access-chip">{level}</span>
	),
	effortLevels: (h?: { checked?: { efforts?: unknown[] } }) =>
		h?.checked?.efforts ?? [],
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
vi.mock("@/lib/api/hooks/use-investigations-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@/lib/api/hooks/use-investigations-orpc")
		>();
	return {
		...actual,
		useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
		useAnswerSecret: () => ({ mutate: vi.fn(), isPending: false }),
		useCompactThread: () => ({ mutateAsync: vi.fn(), isPending: false }),
	};
});
vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@/lib/api/hooks/use-references-orpc")
		>();
	return {
		...actual,
		useReferenceSearch: () => ({
			data: undefined,
			isFetching: false,
			error: null,
		}),
		useReferenceUse: () => ({ mutate: vi.fn() }),
		useResolveLinks: () => ({ mutate: vi.fn() }),
	};
});
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>();
	return {
		...actual,
		fetchServerDraft: async () => null,
		useServerDraft: () => ({ data: null, isPending: false }),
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
	localStorage.clear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const THREAD = "00000000-0000-4000-8000-000000000001";

const PERMISSION_ASK: PendingAsk = {
	askId: "ask-permission-1",
	threadId: THREAD,
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Run kubectl rollout restart deploy/api",
	detail: "kubectl rollout restart deploy/api",
	openedAt: "2026-11-11T10:00:00.000Z",
	permission: {
		toolKind: "execute",
		options: [
			{ optionId: "a", name: "Allow", kind: "allow_once" },
			{ optionId: "d", name: "Deny", kind: "reject_once" },
		],
	},
};

const SINGLE_PICK_ASK: PendingAsk = {
	askId: "ask-single-1",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Which environment?",
	openedAt: "2026-11-11T10:00:00.000Z",
	questions: [
		{
			id: "env",
			prompt: "Which environment?",
			multiSelect: false,
			allowOther: false,
			options: [
				{ id: "prod", label: "Production" },
				{ id: "staging", label: "Staging" },
			],
		},
	],
};

const MULTI_SELECT_ASK: PendingAsk = {
	askId: "ask-multi-select-1",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Which services?",
	openedAt: "2026-11-11T10:00:00.000Z",
	questions: [
		{
			id: "svc",
			prompt: "Which services?",
			multiSelect: true,
			allowOther: false,
			options: [
				{ id: "api", label: "API" },
				{ id: "web", label: "Web" },
			],
		},
	],
};

const MULTI_QUESTION_ASK: PendingAsk = {
	askId: "ask-multi-q-1",
	threadId: THREAD,
	kind: "question",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Environment and region",
	openedAt: "2026-11-11T10:00:00.000Z",
	questions: [
		{
			id: "env",
			prompt: "Which environment?",
			multiSelect: false,
			allowOther: false,
			options: [
				{ id: "prod", label: "Production" },
				{ id: "staging", label: "Staging" },
			],
		},
		{
			id: "region",
			prompt: "Which region?",
			multiSelect: false,
			allowOther: false,
			options: [
				{ id: "us", label: "US" },
				{ id: "eu", label: "EU" },
			],
		},
	],
};

const agent = () =>
	({
		id: "claude-code",
		label: "Claude Code",
		checked: { outcome: "answers-acp", images: true, efforts: [] },
	}) as unknown as HarnessStatus;

async function renderComposer(over: Partial<ComposerProps> = {}) {
	const props: ComposerProps = {
		state: "ready",
		onSend: vi.fn(),
		placeholder: "Type to decline with feedback",
		choice: {
			harness: agent(),
			model: "sonnet",
			effort: null,
			accessLevel: "supervised",
		},
		onChoice: vi.fn(),
		...over,
	};
	await act(async () => root.render(<Composer {...props} />));
	await settleEditor();
	return props;
}

const q = (id: string) =>
	container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const primaryControls = (box: Element) =>
	Array.from(
		box.querySelectorAll<HTMLElement>(
			'[data-variant="primary"], [data-variant="default"]',
		),
	).map((el) => el.getAttribute("data-testid"));

async function typeFeedback(text: string) {
	const editor = getEditor(q("composer-input") as HTMLElement);
	await act(async () => {
		editor.commands.clearContent();
		if (text) editor.commands.insertContent(text);
	});
}

describe("composer dock lead (#1345)", () => {
	it("makes Allow once the only primary when a waiting ask is docked and the composer is empty", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[PERMISSION_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		const box = q("composer-box") as HTMLElement;
		expect(q("ask-dock-allow")?.getAttribute("data-variant")).toBe("primary");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("secondary");
		expect(primaryControls(box)).toEqual(["ask-dock-allow"]);
	});

	it("hands primary to Send and demotes Allow once to secondary once feedback is typed", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[PERMISSION_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		await typeFeedback("Do not restart production now");
		const box = q("composer-box") as HTMLElement;
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("primary");
		expect(q("ask-dock-allow")?.getAttribute("data-variant")).toBe("secondary");
		expect(primaryControls(box)).toEqual(["composer-send"]);
	});

	it("keeps Send primary when no ask is docked", async () => {
		await renderComposer();
		const box = q("composer-box") as HTMLElement;
		expect(q("ask-dock-allow")).toBeNull();
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("primary");
		expect(primaryControls(box)).toEqual(["composer-send"]);
	});

	it("keeps AskDock's answer primary when rendered outside a composer", async () => {
		await act(async () => {
			root.render(
				<AskDock
					asks={[PERMISSION_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>,
			);
		});
		expect(q("ask-dock-allow")?.getAttribute("data-variant")).toBe("primary");
	});

	it("makes Deny with a reason submit primary when empty and secondary once typed", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[PERMISSION_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		await act(async () => {
			q("ask-dock-deny-reason")?.click();
		});
		const reasonInput = q("ask-dock-reason");
		expect(reasonInput).not.toBeNull();
		const denySubmit = reasonInput
			?.closest("form")
			?.querySelector<HTMLButtonElement>('button[type="submit"]');
		expect(denySubmit?.textContent).toBe("Deny");

		const box = q("composer-box") as HTMLElement;
		expect(denySubmit?.getAttribute("data-variant")).toBe("primary");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("secondary");
		expect(
			Array.from(
				box.querySelectorAll<HTMLElement>(
					'[data-variant="primary"], [data-variant="default"]',
				),
			),
		).toEqual([denySubmit]);

		await typeFeedback("Use staging instead");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("primary");
		expect(denySubmit?.getAttribute("data-variant")).toBe("secondary");
		expect(primaryControls(box)).toEqual(["composer-send"]);
	});

	it("keeps Send primary when a lone single-select question is docked and the composer is empty", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[SINGLE_PICK_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		const box = q("composer-box") as HTMLElement;
		expect(q("ask-dock-submit")).toBeNull();
		expect(
			q("ask-dock")?.querySelector(
				'[data-variant="primary"], [data-variant="default"]',
			),
		).toBeNull();
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("primary");
		expect(primaryControls(box)).toEqual(["composer-send"]);
	});

	it("makes Answer primary when a multi-select question is docked and the composer is empty", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[MULTI_SELECT_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		const box = q("composer-box") as HTMLElement;
		expect(q("ask-dock-submit")?.getAttribute("data-variant")).toBe("primary");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("secondary");
		expect(primaryControls(box)).toEqual(["ask-dock-submit"]);

		await typeFeedback("Wait for both");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("primary");
		expect(q("ask-dock-submit")?.getAttribute("data-variant")).toBe(
			"secondary",
		);
		expect(primaryControls(box)).toEqual(["composer-send"]);
	});

	it("makes Answer primary when a multi-question ask is docked and the composer is empty", async () => {
		await renderComposer({
			dock: (
				<AskDock
					asks={[MULTI_QUESTION_ASK]}
					threadId={THREAD}
					agent="Claude Code"
				/>
			),
		});
		const box = q("composer-box") as HTMLElement;
		expect(q("ask-dock-submit")?.getAttribute("data-variant")).toBe("primary");
		expect(q("composer-send")?.getAttribute("data-variant")).toBe("secondary");
		expect(primaryControls(box)).toEqual(["ask-dock-submit"]);
	});
});
