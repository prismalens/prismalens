// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type PendingAsk, runState } from "@prismalens/contracts";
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
	useAgentChoice: () => ({ harnesses: [], isLoading: false }),
}));

const RUN = "00000000-0000-4000-8000-000000000001";
const AT = "2026-11-12T11:00:00.000Z";

it.each([
	{ status: "completed", kind: "question", label: "Run 1 concluded" },
	{ status: "cancelled", kind: "permission", label: "Run 1 stopped" },
] as const)(
	"shows Done and $label even with a leftover $kind",
	async ({ status, kind, label }) => {
		const investigation = {
			id: RUN,
			kind: "investigation",
			status,
			harness: "codex",
			model: "gpt-4o",
			createdAt: AT,
			updatedAt: AT,
			completedAt: AT,
		};
		const ask: PendingAsk = {
			askId: "00000000-0000-4000-8000-000000000002",
			threadId: RUN,
			kind,
			title: "May I run the migration?",
			openedAt: AT,
			requiresHost: false,
			source: { kind: "agent" },
		};
		const record = {
			incident: { id: "incident-1" },
			runs: [investigation],
			draft: false,
			liveRun: null,
			run: {
				investigation,
				state: runState(status),
				events: [],
				pending: [],
				steps: [],
				asks: [],
				openAsks: [ask],
			},
		} as unknown as IncidentRecord;
		const { container } = await renderWithApp(
			<IncidentRecordContext.Provider value={record}>
				<RunPage />
			</IncidentRecordContext.Provider>,
			{
				api: {
					"threads.asks": { asks: [] },
					"threads.context": { pullRequests: [] },
					"threads.visit": { ok: true },
					"threadTree.links": { subagents: [] },
					"references.citations": { citations: [] },
				},
			},
		);

		const strip = container.querySelector('[data-testid="run-strip-label"]');
		expect(strip?.getAttribute("data-state")).toBe("done");
		expect(strip?.querySelector('[data-status="done"]')?.textContent).toBe(
			"Done",
		);
		expect(strip?.querySelector(".sr-only")?.textContent).toBe(label);
	},
);
