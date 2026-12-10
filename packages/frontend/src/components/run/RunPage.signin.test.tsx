// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { runState } from "@prismalens/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import {
	type IncidentRecord,
	IncidentRecordContext,
} from "@/components/incidents/record-context";
import { renderWithApp } from "@/test/render";
import { RunPage } from "./RunPage";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useLocation: () => ({ hash: "" }),
	useNavigate: () => vi.fn(),
	useRouter: () => ({}),
	useSearch: () => ({}),
}));
vi.mock("./IncidentHeader", () => ({
	IncidentHeader: ({ trailing }: { trailing: ReactNode }) => (
		<header>{trailing}</header>
	),
}));
vi.mock("@/components/investigation/Transcript", () => ({
	Transcript: () => null,
}));
vi.mock("@/components/investigation/DockedComposer", () => ({
	DockedComposer: () => null,
}));
vi.mock("@/components/overview/SituationCard", () => ({
	SituationCard: () => null,
}));
vi.mock("@/components/overview/use-overview", () => ({
	useOverview: () => ({}),
}));
vi.mock("@/components/shell/PanelShell", () => ({ RightPanel: () => null }));
vi.mock("@/components/thread/slots", () => ({ usePageSlots: () => ({}) }));
vi.mock("@/components/agent/agent-choice", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/agent/agent-choice")>()),
	useAgentChoice: () => ({
		harnesses: [
			{
				id: "codex",
				label: "Codex",
				loginHint: "`codex login`, or `OPENAI_API_KEY` in env",
				models: { entries: [] },
			},
		],
		isLoading: false,
	}),
}));

const RUN = "00000000-0000-4000-8000-000000000001";
const AT = "2026-11-12T11:00:00.000Z";

const api = {
	"threads.asks": { asks: [] },
	"threads.context": { pullRequests: [] },
	"threads.visit": { ok: true },
	"threadTree.links": { subagents: [] },
	"references.citations": { citations: [] },
	"terminal.availability": { available: true },
};

it("offers Sign in before Resume on an interrupted (not failed) run with a sign_in cut", async () => {
	const investigation = {
		id: RUN,
		kind: "investigation",
		status: "completed",
		harness: "codex",
		model: "gpt-4o",
		createdAt: AT,
		updatedAt: AT,
		completedAt: AT,
		cut: { turnId: "t-1", cause: "sign_in" },
		error:
			"Not resumed: Codex needs you to sign in again before it can reopen this thread's conversation.",
	};
	const record = {
		incident: { id: "incident-1" },
		runs: [investigation],
		draft: false,
		liveRun: null,
		run: {
			investigation,
			state: runState("completed"),
			events: [],
			pending: [],
			steps: [],
			asks: [],
			openAsks: [],
		},
	} as unknown as IncidentRecord;

	const { container } = await renderWithApp(
		<IncidentRecordContext.Provider value={record}>
			<RunPage />
		</IncidentRecordContext.Provider>,
		{ api },
	);

	const actions = Array.from(
		container.querySelectorAll(
			'[data-testid="run-strip-sign-in"], [data-testid="run-strip-resume"]',
		),
	).map((el) => el.getAttribute("data-testid"));
	expect(actions).toEqual(["run-strip-sign-in", "run-strip-resume"]);
	expect(
		container
			.querySelector('[data-testid="run-strip-sign-in"]')
			?.getAttribute("title"),
	).toBe("Run codex login, then Resume");
});

it("offers Sign in on a failed sign_in cut even when the error text has no sign-in words", async () => {
	const investigation = {
		id: RUN,
		kind: "investigation",
		status: "failed",
		endReason: "interrupted",
		harness: "codex",
		model: "gpt-4o",
		createdAt: AT,
		updatedAt: AT,
		completedAt: AT,
		cut: { turnId: "t-1", cause: "sign_in" },
		error: null,
	};
	const record = {
		incident: { id: "incident-1" },
		runs: [investigation],
		draft: false,
		liveRun: null,
		run: {
			investigation,
			state: runState("failed"),
			events: [],
			pending: [],
			steps: [],
			asks: [],
			openAsks: [],
		},
	} as unknown as IncidentRecord;

	const { container } = await renderWithApp(
		<IncidentRecordContext.Provider value={record}>
			<RunPage />
		</IncidentRecordContext.Provider>,
		{ api },
	);

	const signIn = container.querySelector('[data-testid="run-strip-sign-in"]');
	expect(signIn?.textContent ?? null).toBe("Sign in");
	expect(signIn?.getAttribute("title")).toBe("Run codex login, then Resume");
});
