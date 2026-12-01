// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ComposerDraft, HarnessStatus } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

const SCOPE = "thread:11111111-1111-4111-8111-111111111111" as const;
const saved: ComposerDraft = {
	scope: SCOPE,
	text: "draft abc",
	draftKey: null,
	attachments: [],
	quotes: [],
	references: [],
	choice: null,
	rev: 3,
	generation: 0,
	updatedAt: "2026-11-27T10:00:00.000Z",
} as unknown as ComposerDraft;
// The page's early fetch has the saved draft already when the box mounts.
vi.mock("@/lib/api/hooks/use-drafts-orpc", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks/use-drafts-orpc")>()),
	fetchServerDraft: async () => saved,
	useServerDraft: () => ({ data: saved, isPending: false }),
	useSaveDraft: () => ({ mutateAsync: vi.fn(async () => ({ rev: 4 })) }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

it("letters typed before the box mounted land after a saved draft that is already loaded (#1193 bar 7.k16)", async () => {
	vi.resetModules();
	const { holdComposeText } = await import("@/lib/compose-pending");
	const { Composer } = await import("./Composer");
	holdComposeText("qrs");

	await act(async () =>
		root.render(
			<Composer
				state="ready"
				scope={SCOPE}
				onSend={vi.fn()}
				placeholder="Brief the agent"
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

	const box = container.querySelector<HTMLTextAreaElement>(
		'[data-testid="composer-stand-in"]',
	);
	expect(box?.value).toBe("draft abcqrs");
});
