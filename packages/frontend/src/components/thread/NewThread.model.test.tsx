// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessStatus, RunBase } from "@prismalens/contracts";
import { act, type ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { loadEditorKit } from "./composer/editor/load-kit";
import { settleEditor, typeIn } from "./composer/editor/test-helpers";
import { NewThread } from "./NewThread";

const SERVED = "opencode/big-pickle-free";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useNavigate: () => vi.fn(),
	Link: ({ children }: { children?: ReactNode }) => children,
}));

// Nothing starred, nothing picked; the agent served a model that is not first in its list.
const agent = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	runnable: true,
	modelVia: "acp",
	envModel: null,
	localDefault: { permission: null },
	models: {
		source: "harness",
		asOf: "",
		entries: [
			{ id: "opencode/first-listed", name: "First Listed", status: null },
			{ id: SERVED, name: "Big Pickle", status: null },
		],
	},
	checked: {
		at: "",
		outcome: "answers-acp",
		detail: "answers ACP",
		version: null,
		companionVersion: null,
		servedModel: SERVED,
		effort: null,
		modes: null,
		efforts: [],
		images: true,
		sandbox: null,
	},
} as unknown as HarnessStatus;

beforeAll(() => loadEditorKit());

const sendFirstMessage = async (runBase?: RunBase) => {
	localStorage.clear();
	const sent: { model?: string; workIn?: string; text?: string }[] = [];
	const app = await renderWithApp(
		<TooltipProvider>
			<NewThread
				subject={{ kind: "project", repositoryId: "r1" }}
				branch="main"
				runBase={runBase}
			/>
		</TooltipProvider>,
		{
			api: {
				"settings.harnesses.getHarnesses": {
					harnesses: [agent],
					selection: { harness: "opencode" },
				},
				"settings.harnesses.getSettings": {
					harness: "opencode",
					models: {},
					favourites: [],
				},
				// In a worktree run the default is still loading, so the send names what shows.
				"threads.getSettings": runBase ? () => new Promise(() => {}) : {},
				"drafts.get": null,
				"usage.limits": { agents: [] },
				"threads.start": ({ body }) => {
					sent.push(body as (typeof sent)[number]);
					return { investigationId: "t1" };
				},
			},
		},
	);
	await settleEditor();
	const find = (testId: string) =>
		app.container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	// The chip's full name; the aria-hidden sibling is its phone-width short form.
	await waitForUi(() => {
		expect(
			find("agent-picker")?.querySelector("span.truncate:not([aria-hidden])")
				?.textContent,
		).toBe("Big Pickle");
	});
	const box = find("composer-input");
	if (!box) throw new Error("composer input did not mount");
	await typeIn(box, "go");
	const send = app.container.querySelector<HTMLButtonElement>(
		'button[type="submit"]',
	);
	if (!send) throw new Error("no send button");
	await act(async () => send.click());
	await waitForUi(() => {
		expect(sent).toHaveLength(1);
	});
	return sent[0];
};

describe("NewThread's first message with no starred or picked model", () => {
	it("sends the model the chip shows", async () => {
		const sent = await sendFirstMessage();
		expect(sent?.model).toBe(SERVED);
	});

	it("sends the model the chip shows when the thread runs in a new worktree", async () => {
		const sent = await sendFirstMessage({
			workspace: "worktree",
			branch: "main",
			head: "abc123",
			worktrees: [],
		});
		expect(sent?.workIn).toBe("worktree");
		expect(sent?.model).toBe(SERVED);
	});
});
