// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus } from "@prismalens/contracts";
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
import { Composer } from "./Composer";
import { loadEditorKit } from "./composer/editor/load-kit";
import { settleEditor } from "./composer/editor/test-helpers";

// The real control; its list of agents and models asks the API.
vi.mock("@/components/agent/model-rail", () => ({
	useModelRail: () => ({ name: "Model", isLoading: false }),
}));
vi.mock("@/components/agent/use-model-facts", () => ({
	useModelFacts: () => undefined,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/agent/AgentPicker", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/AgentPicker")>()),
	useAgentChoice: () => ({ axes: { accessLevels: {} } }),
	defaultAccessOf: () => ({
		level: { level: "supervised", from: "prismalens" },
	}),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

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

async function render(
	id: string,
	label: string,
	checked: Record<string, unknown>,
) {
	const harness = {
		id,
		label,
		checked: { outcome: "answers-acp", images: true, ...checked },
	} as unknown as HarnessStatus;
	await act(async () =>
		root.render(
			<Composer
				state="ready"
				onSend={vi.fn()}
				placeholder="Ask"
				choice={{
					harness,
					model: "m",
					effort: null,
					accessLevel: "supervised",
				}}
				onChoice={vi.fn()}
			/>,
		),
	);
	await settleEditor();
}

const chip = () =>
	container.querySelector<HTMLElement>('[data-testid="effort-chip"]');
const box = () => container.querySelector('[data-testid="composer-input"]');

describe("the composer's effort chip (COMP1)", () => {
	it.each([
		["has no efforts and no effort option", {}],
		["lists an empty efforts array", { efforts: [] }],
	])("is absent when Codex %s", async (_, checked) => {
		await render("codex", "Codex", checked);
		expect(box()).not.toBeNull();
		expect(chip()).toBeNull();
	});

	it("shows the listed level when the agent lists efforts", async () => {
		await render("codex", "Codex", {
			efforts: [{ id: "high", name: "High", default: true }],
		});
		expect(chip()?.getAttribute("aria-label")).toBe("Effort: High");
	});

	it("shows the offered level when the agent has only an effort option", async () => {
		await render("codex", "Codex", {
			effort: { values: ["low", "high"], default: "low" },
		});
		expect(chip()?.getAttribute("aria-label")).toBe("Effort: Low");
	});
});
