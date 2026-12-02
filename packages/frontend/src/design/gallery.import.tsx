// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, historyRows } from "@prismalens/config/harness";
import type {
	HarnessStatus,
	ImportCandidate,
	ProjectImportResult,
	ProjectImportScan,
} from "@prismalens/contracts";
import {
	AgentRecoveryView,
	NoAgentView,
} from "@/components/home/AgentRecovery";
import {
	ImportFailed,
	ImportList,
	ImportResults,
	ImportScanning,
} from "@/components/projects/ImportProjects";
import { WelcomeAsk, WelcomeFrame } from "@/components/welcome/Welcome";
import type { GallerySection } from "./gallery";

// Only agents with a history reader appear in a scan.
const [A, B, C, D, E, F] = historyRows().map((r) => r.id) as string[];
const label = (id: string | undefined) =>
	id
		? (HARNESS_REGISTRY[id as keyof typeof HARNESS_REGISTRY]?.label ?? id)
		: "";

const DAY = 86_400_000;
const NOW = Date.now();

const row = (
	name: string,
	days: number | null,
	agents: string[],
	extra: Partial<ImportCandidate> = {},
): ImportCandidate => ({
	path: `/home/dev/code/${name}`,
	shownPath: `~/code/${name}`,
	name,
	remote: `https://github.com/acme/${name}.git`,
	plain: false,
	lastUsed: days === null ? null : NOW - days * DAY,
	agents: agents.map((agent, i) => ({
		agent,
		lastUsed: days === null ? null : NOW - (days + i) * DAY,
		sessions: 3,
	})),
	checked: days !== null && days <= 30,
	alreadyAdded: false,
	...extra,
});

const SCAN: ProjectImportScan = {
	candidates: [
		row("checkout-api", 0, [A, B]),
		row("web-dashboard", 2, [B]),
		row("billing-service", 9, [A, C, D]),
		row("notes", 21, [C], { remote: null, plain: true }),
		row("legacy-importer", 64, [A]),
		row("scratch", null, [D], { remote: null, plain: true }),
		row("infra", 4, [A], { alreadyAdded: true, checked: false }),
	],
	agents: [
		{
			agent: A,
			name: label(A),
			state: "found",
			found: 4,
			cutShort: false,
		},
		{
			agent: B,
			name: label(B),
			state: "found",
			found: 2,
			cutShort: false,
		},
		{
			agent: C,
			name: label(C),
			state: "found",
			found: 2,
			cutShort: false,
		},
		{
			agent: D,
			name: label(D),
			state: "found",
			found: 2,
			cutShort: false,
		},
		{
			agent: E,
			name: label(E),
			state: "not-installed",
			found: 0,
			cutShort: false,
		},
		{
			agent: F,
			name: label(F),
			state: "unreadable",
			reason: "EACCES",
			found: 0,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 2, notInTime: 0, overLimit: 0 },
};

/** Realistic worst values: a long folder name, non-Latin text, a deep Windows path, every agent on one row. */
const WORST: ProjectImportScan = {
	candidates: [
		row(
			"northwind-industries-holdings-customer-portal-frontend-v2",
			0,
			historyRows().map((r) => r.id),
			{
				path: String.raw`C:\Users\aleksandra.wisniewska-kowalczyk\source\repos\clients\northwind\northwind-industries-holdings-customer-portal-frontend-v2`,
				shownPath: String.raw`~\source\repos\clients\northwind\northwind-industries-holdings-customer-portal-frontend-v2`,
			},
		),
		row("ドキュメント整理ツール", 1, [A], { remote: null, plain: true }),
		row("x", 3, [B]),
	],
	agents: SCAN.agents,
	dropped: { otherDrives: 12, notInTime: 3, overLimit: 148 },
};

/** Past the filter's threshold: the box shows, and checked rows hide behind it. */
const MANY: ProjectImportScan = {
	...SCAN,
	candidates: [
		...SCAN.candidates,
		...Array.from({ length: 18 }, (_, i) =>
			row(`service-${String(i + 1).padStart(2, "0")}`, i + 1, [A]),
		),
	],
};

const EMPTY: ProjectImportScan = {
	candidates: [],
	agents: [
		{
			agent: A,
			name: label(A),
			state: "none",
			found: 0,
			cutShort: false,
		},
		{
			agent: B,
			name: label(B),
			state: "not-installed",
			found: 0,
			cutShort: false,
		},
	],
	dropped: { otherDrives: 0, notInTime: 0, overLimit: 0 },
};

const RESULTS: ProjectImportResult["results"] = [
	{ path: "/home/dev/code/checkout-api", outcome: "added", repositoryId: "r1" },
	{
		path: "/home/dev/code/web-dashboard",
		outcome: "already-added",
		repositoryId: "r2",
	},
	{
		path: "/home/dev/code/billing-service",
		outcome: "failed",
		repositoryId: null,
		reason: "This folder is gone.",
	},
];

/** The picked agent as the recovery panel sees it, in each state it explains. */
const agent = (extra: Partial<HarnessStatus>): HarnessStatus =>
	({
		id: A,
		label: label(A),
		binary: A,
		installed: true,
		off: false,
		install: `npm i -g ${A}`,
		loginHint: `Run \`${A} login\` in a terminal.`,
		...extra,
	}) as unknown as HarnessStatus;
const RECOVERY: [string, string, HarnessStatus, boolean][] = [
	[
		"missing",
		"Not installed: the install command",
		agent({ installed: false }),
		false,
	],
	["unchecked", "Installed, never checked: Check now", agent({}), false],
	[
		"sign-in",
		"Checked, asks for a sign-in: the login command",
		agent({
			checked: { outcome: "sign-in-needed", detail: "sign-in needed" },
		} as unknown as Partial<HarnessStatus>),
		false,
	],
	["ready", "Ready after Check again", agent({}), true],
];

const byPath = new Map(SCAN.candidates.map((c) => [c.path, c]));
const noop = () => {};
const frame = (id: string, body: React.ReactNode) => (
	<div className="bg-canvas px-4" data-testid={`gallery-${id}`}>
		<WelcomeFrame onSkip={noop}>{body}</WelcomeFrame>
	</div>
);

/** First run's one-time screen (#1239): the ask, the scan, the list, empty and mixed results. */
export const importGallery: GallerySection[] = [
	{
		id: "project-import-ask",
		title: "First run's one-time screen, before anything is read",
		render: () =>
			frame(
				"project-import-ask",
				<WelcomeAsk
					names="Claude Code, Codex and OpenCode"
					onLook={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-scanning",
		title: "The scan running",
		render: () => frame("project-import-scanning", <ImportScanning />),
	},
	{
		id: "project-import-list",
		title:
			"The settled list: pre-checked rows, agent marks, Already added, each agent's line",
		render: () =>
			frame(
				"project-import-list",
				<ImportList
					data={SCAN}
					picked={
						new Set(SCAN.candidates.filter((c) => c.checked).map((c) => c.path))
					}
					setPicked={noop}
					filter=""
					setFilter={noop}
					pending={false}
					error={null}
					onAdd={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-worst",
		title:
			"Worst realistic rows: long names, non-Latin, deep path, every agent, nothing picked",
		render: () =>
			frame(
				"project-import-worst",
				<ImportList
					data={WORST}
					picked={new Set()}
					setPicked={noop}
					filter=""
					setFilter={noop}
					pending={false}
					error={null}
					onAdd={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-empty",
		title: "No history found",
		render: () =>
			frame(
				"project-import-empty",
				<ImportList
					data={EMPTY}
					picked={new Set()}
					setPicked={noop}
					filter=""
					setFilter={noop}
					pending={false}
					error={null}
					onAdd={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-results",
		title: "Mixed results: added, already added, failed with Retry",
		render: () =>
			frame(
				"project-import-results",
				<ImportResults
					results={RESULTS}
					byPath={byPath}
					pending={false}
					onRetry={noop}
					onContinue={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-failed",
		title: "The scan failed: Retry, or choose the folder by hand",
		render: () =>
			frame(
				"project-import-failed",
				<ImportFailed busy={false} onRetry={noop} onChooseFolder={noop} />,
			),
	},
	{
		id: "project-import-filtered",
		title: "A filter hiding checked rows: the count and Clear selection",
		render: () =>
			frame(
				"project-import-filtered",
				<ImportList
					data={MANY}
					picked={
						new Set(MANY.candidates.filter((c) => c.checked).map((c) => c.path))
					}
					setPicked={noop}
					filter="billing"
					setFilter={noop}
					pending={false}
					error={null}
					onAdd={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "project-import-retry-failed",
		title: "Retry itself failed: the rows stay, with why",
		render: () =>
			frame(
				"project-import-retry-failed",
				<ImportResults
					results={RESULTS}
					byPath={byPath}
					pending={false}
					error="Could not reach PrismaLens."
					onRetry={noop}
					onContinue={noop}
					onChooseFolder={noop}
				/>,
			),
	},
	{
		id: "agent-recovery-none",
		title: "Composer's agent setup: no agent can run here",
		render: () => (
			<div className="max-w-[680px]" data-testid="gallery-agent-recovery-none">
				<NoAgentView onSetUp={noop} onClose={noop} />
			</div>
		),
	},
	...RECOVERY.map(
		([state, title, a, ready]): GallerySection => ({
			id: `agent-recovery-${state}`,
			title: `Composer's agent setup: ${title}`,
			render: () => (
				<div
					className="max-w-[680px]"
					data-testid={`gallery-agent-recovery-${state}`}
				>
					<AgentRecoveryView
						agent={a}
						ready={ready}
						checking={false}
						onCheck={noop}
						onClose={noop}
					/>
				</div>
			),
		}),
	),
];
