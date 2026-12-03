// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEditorKit } from "@/components/thread/composer/editor/load-kit";
import { settleEditor, typeIn } from "../thread/composer/editor/test-helpers";
import { DockedComposer } from "./DockedComposer";

const h = vi.hoisted(() => {
	const agent = (id: string, label: string) => ({
		id,
		label,
		installed: true,
		checked: null,
	});
	return {
		mutate: vi.fn(),
		record: {} as Record<string, unknown>,
		sendMessage: vi.fn(),
		settingsLevel: "auto",
		opencode: agent("opencode", "OpenCode"),
		codex: agent("codex", "Codex"),
	};
});

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));
// The real permission chip; the other chips and the stored choice are stubbed.
vi.mock("@/components/agent/AgentPicker", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/AgentPicker")>()),
	ModelChip: () => null,
	EffortChip: () => null,
	defaultAccessOf: () => ({
		level: { level: h.settingsLevel, from: "agent" },
	}),
	useAgentChoice: () => ({
		harnesses: [h.opencode, h.codex],
		effective: h.opencode,
		model: "vendor/a",
		models: { opencode: "vendor/a", codex: "gpt-x" },
		efforts: { opencode: "low" },
		axes: { accessLevels: {} },
	}),
}));
vi.mock("@/lib/api/hooks", () => ({
	useUpdateHarnessSettings: () => ({ mutate: h.mutate }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQuery: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/orpc-client", () => {
	const dummy = { queryOptions: () => ({}), mutationOptions: () => ({}) };
	return {
		orpc: {
			investigations: { handoff: dummy, compact: dummy },
			threads: { statuses: dummy },
			references: { search: dummy, use: dummy, resolve: dummy },
			drafts: { get: dummy, put: dummy, delete: dummy, attachments: dummy },
		},
	};
});
vi.mock("@/lib/api/hooks/use-references-orpc", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/api/hooks/use-references-orpc")>();
	return {
		...actual,
		useReferenceSearch: () => ({ data: undefined, isFetching: false, error: null }),
		useReferenceUse: () => ({ mutate: vi.fn() }),
		useResolveLinks: () => ({ mutate: vi.fn() }),
	};
});
vi.mock("@/lib/api/hooks/use-drafts-orpc", () => ({
	useServerDraft: () => ({ data: undefined, isPending: false, isLoading: false }),
	useSaveDraft: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
	useDeleteDraft: () => ({ mutate: vi.fn() }),
	useDraftAttachments: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useCompactThread: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/components/incidents/record-context", () => ({
	useIncidentRecord: () => h.record,
}));
vi.mock("@/components/incidents/run-facts", () => ({
	useRunAgentModel: () => ({ agent: "OpenCode", model: "m" }),
	runEffort: () => null,
	runNumber: () => 1,
	runElapsed: () => 0,
	runTimed: () => false,
	modelSource: () => "the agent's own",
	runAccessLine: () => null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const q = <T extends Element = HTMLElement>(testId: string) =>
	container.querySelector(`[data-testid="${testId}"]`) as T;
const click = (testId: string) => act(async () => q(testId).click());

async function type(text: string) {
	const field = q("composer-input");
	await typeIn(field, text);
}

function setRecord(over: Record<string, unknown> = {}) {
	h.record = {
		run: {
			state: over.draft ? null : "completed",
			events: [],
			pending: [],
			investigation: over.draft
				? null
				: {
						id: "inv-1",
						harness: "opencode",
						model: "vendor/run",
						effort: "medium",
						agentMode: "build",
						accessLevel: "auto-edits",
					},
			sendMessage: h.sendMessage,
			stop: vi.fn(),
			waiting: 0,
			queued: [],
			asks: [],
			steps: [],
			awaiting: false,
			stopRequested: false,
			continuable: false,
			resumable: true,
			undeliverable: null,
			clearUndeliverable: vi.fn(),
		},
		draft: false,
		draftChoice: {},
		setDraftChoice: vi.fn(),
		draftText: "",
		setDraftText: vi.fn(),
		runs: [],
		liveRun: null,
		incident: { id: "inc-1", alertCount: 1 },
		isStarting: false,
		investigate: vi.fn(),
		chat: vi.fn(),
		newRun: vi.fn(),
		addNote: vi.fn(),
		...over,
	};
}

async function render() {
	await act(async () => root.render(createElement(DockedComposer, {})));
	await settleEditor();
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	h.mutate.mockReset();
	h.sendMessage.mockReset();
	h.settingsLevel = "auto";
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

// The editor's code loads after the box paints (#1101 category 12); these tests start with it loaded.
beforeAll(() => loadEditorKit());

describe("the incident page composer on a finished run (COMP1)", () => {
	const q2 = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

	const pickLevel = async (rowId: string) => {
		const chip = q2("access-chip");
		if (!chip) throw new Error("no access chip");
		await act(async () => chip.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const row = q2(rowId);
		if (!row) throw new Error("the access chip did not open");
		await act(async () => row.click());
	};

	it("leaves the access chip unlocked and sends a Full access pick with the follow-up as accessLevel", async () => {
		setRecord({});
		await render();
		const chip = q2("access-chip");
		if (!chip) throw new Error("no access chip");
		expect(chip.getAttribute("data-locked")).toBeNull();
		await act(async () => chip.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const row = q2("access-level-full-access");
		if (!row) throw new Error("the access chip did not open");
		await act(async () => row.click());
		await type("fix it");
		await click("composer-send");

		expect(h.record.newRun).not.toHaveBeenCalled();
		expect(h.sendMessage).toHaveBeenCalledTimes(1);
		const [text, , options] = h.sendMessage.mock.calls[0] as [
			string,
			string,
			{ to?: object; fields?: { accessLevel?: string } },
		];
		expect(text).toBe("fix it");
		// useInvestigationRun spreads `to` and `fields` into the message body.
		const { draftScope: _scope, ...sent } = {
			...options.to,
			...options.fields,
		} as Record<string, unknown>;
		expect(sent).toEqual({ accessLevel: "full-access" });
	});

	it("clears the picked access level after sending so the next untouched send carries no accessLevel", async () => {
		setRecord({});
		await render();
		await pickLevel("access-level-full-access");
		await type("fix it");
		await click("composer-send");

		expect(h.sendMessage).toHaveBeenCalledTimes(1);
		const firstOptions = h.sendMessage.mock.calls[0]?.[2] as {
			to?: { accessLevel?: string };
		};
		expect(firstOptions.to).toEqual({ accessLevel: "full-access" });

		await type("next step");
		await click("composer-send");

		expect(h.sendMessage).toHaveBeenCalledTimes(2);
		expect(h.sendMessage.mock.calls[1]?.[0]).toBe("next step");
		const secondOptions = h.sendMessage.mock.calls[1]?.[2] as {
			to?: { accessLevel?: string };
			fields?: { accessLevel?: string };
		};
		expect(secondOptions.to).toBeUndefined();
		expect(secondOptions.fields?.accessLevel).toBeUndefined();
	});

	it("keeps an access level picked while an earlier send is pending so the next send carries it", async () => {
		let resolveFirst!: () => void;
		h.sendMessage.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveFirst = resolve;
				}),
		);
		setRecord({});
		await render();
		await pickLevel("access-level-full-access");
		await type("fix it");
		await click("composer-send");

		expect(h.sendMessage).toHaveBeenCalledTimes(1);
		const firstOptions = h.sendMessage.mock.calls[0]?.[2] as {
			to?: { accessLevel?: string };
		};
		expect(firstOptions.to).toEqual({ accessLevel: "full-access" });

		await pickLevel("access-level-auto");
		await act(async () => {
			resolveFirst();
		});

		await type("next step");
		await click("composer-send");

		expect(h.sendMessage).toHaveBeenCalledTimes(2);
		expect(h.sendMessage.mock.calls[1]?.[0]).toBe("next step");
		const secondOptions = h.sendMessage.mock.calls[1]?.[2] as {
			to?: { accessLevel?: string };
		};
		expect(secondOptions.to).toEqual({ accessLevel: "auto" });
	});

	it("locks the access chip while the run is live and picking does not call record.newRun", async () => {
		setRecord({});
		(h.record.run as { state: string }).state = "working";
		await render();
		const chip = q2("access-chip");
		if (!chip) throw new Error("no access chip");
		expect(chip.getAttribute("data-locked")).toBe("");
		await act(async () => chip.click());
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		const row = q2("access-level-full-access");
		await act(async () => row?.click());
		expect(row).toBeNull();
		expect(h.record.newRun).not.toHaveBeenCalled();
	});
});
