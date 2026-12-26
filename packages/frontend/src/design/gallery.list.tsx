// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	PendingAsk,
	ThreadRow,
	ThreadStatus,
	ThreadStatusInfo,
	ThreadUnit,
} from "@prismalens/contracts";
import { THREAD_STATUSES } from "@prismalens/contracts";
import { FolderGit2 } from "lucide-react";
import type { ComponentProps } from "react";
import { fact } from "@/components/kit/fact";
import { StartedByMark, startedByLabel } from "@/components/kit/MarkBadges";
import { statusWord } from "@/components/kit/Status";
import { SurfaceMore } from "@/components/kit/Surface";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import {
	type ProjectFaces,
	RowProjectIcons,
} from "@/components/shell/RowLines";
import { ListFilter } from "@/components/shell/ThreadList";
import { ThreadListView } from "@/components/shell/ThreadListView";
import { ThreadMenu } from "@/components/shell/ThreadMenu";
import { StatusLabel, StatusMark } from "@/components/shell/ThreadStatus";
import type { ThreadCtx } from "@/components/shell/thread.actions";
import { threadList } from "@/lib/thread-list";
import { infoReason, useCronWords } from "@/lib/thread-status";
import { fixtureId, type GallerySection } from "./gallery";

const NOW = Date.parse("2026-11-12T15:15:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Fx {
	n: number;
	title: string;
	/** The thread whose agent started this one. */
	parent?: number;
	state: ThreadStatusInfo;
	ago: number;
	say: string;
	pr?: ThreadRow["pr"];
	seen?: boolean;
	settled?: boolean;
	pinned?: boolean;
	limit?: ThreadRow["limit"];
	error?: string;
	/** Messages held behind a pause. */
	held?: number;
}

const st = (status: ThreadStatus, extra: Partial<ThreadStatusInfo> = {}) => ({
	status,
	...extra,
});

/** The 40-thread fixture: flat, 12 started by 3 starters, in every status (#1101 category 1). */
const FX: Fx[] = [
	{
		n: 1,
		title: "Checkout 502s after deploy",
		state: st("working"),
		ago: 3,
		say: "Two threads are still running.",
		seen: true,
	},
	{
		n: 2,
		parent: 1,
		title: "Restart the checkout pods",
		state: st("approval"),
		ago: 4,
		say: "A rolling restart clears the stuck connections.",
	},
	{
		n: 3,
		parent: 1,
		title: "Bisect the deploy",
		state: st("working"),
		ago: 0,
		say: "Testing commit 4 of 9.",
	},
	{
		n: 4,
		parent: 1,
		title: "Check replica lag",
		state: st("working", { quietSince: ago(14) }),
		ago: 14,
		say: "Waiting on the metrics query.",
	},
	{
		n: 5,
		parent: 1,
		title: "Draft the rollback PR",
		state: st("waiting", {
			waitingOn: { kind: "pr", number: 331, until: "checks_done" },
		}),
		ago: 6,
		say: "Watching its checks.",
		pr: { number: 331, tone: "failing" },
		seen: true,
	},
	{
		n: 6,
		title: "Which commit changed maxIdle?",
		state: st("question"),
		ago: 2,
		say: "Which should I test first?",
	},
	{
		n: 7,
		parent: 1,
		title: "Summarise the timeline",
		state: st("done"),
		ago: 9,
		say: "Deploy at 13:58, errors from 14:01.",
	},
	...[8, 9, 10].map((n) => ({
		n,
		parent: 1,
		title: `Collect error samples ${n - 7}`,
		state: st("done"),
		ago: 20 + n,
		say: "Saved the traces.",
		seen: true,
	})),
	{
		n: 11,
		title: "Flaky test in payments",
		state: st("done"),
		ago: 8,
		say: "Three threads chase the flake.",
		pinned: true,
		seen: true,
	},
	{
		n: 12,
		parent: 11,
		title: "Run the suite 50 times",
		state: st("question"),
		ago: 5,
		say: "Race detector on?",
	},
	{
		n: 13,
		parent: 11,
		title: "Rerun under load",
		state: st("failed"),
		ago: 11,
		say: "",
		error: "The load generator exited with code 137.",
	},
	{
		n: 14,
		parent: 11,
		title: "Watch the nightly run",
		state: st("waiting", {
			waitingOn: { kind: "cron", schedule: "*/30 * * * *", nextAt: ago(-14) },
		}),
		ago: 16,
		say: "Checking every 30 minutes.",
		seen: true,
	},
	{
		n: 15,
		parent: 11,
		title: "Retry after the cache warms",
		state: st("waiting", { waitingOn: { kind: "wake", at: ago(-35) } }),
		ago: 12,
		say: "Looking again later.",
		seen: true,
	},
	{
		n: 16,
		title: "Nightly dependency upgrade",
		state: st("limited", { mode: "usage_limit" }),
		ago: 20,
		say: "Hit the usage limit.",
		limit: { resetsAt: ago(-47), mode: "usage_limit", nextAttemptAt: ago(-47) },
	},
	{
		n: 17,
		parent: 16,
		title: "Upgrade the API client",
		state: st("blocked", { mode: "key_rejected" }),
		ago: 22,
		say: "",
		limit: { resetsAt: null, mode: "key_rejected" },
	},
	{
		n: 18,
		parent: 16,
		title: "Run the type checks",
		state: st("working"),
		ago: 1,
		say: "Type checking 412 files.",
	},
	{
		n: 19,
		title: "Release notes draft",
		state: st("waiting", { waitingOn: { kind: "wake", at: ago(-90) } }),
		ago: 18,
		say: "Waking at the release cut.",
		pr: { number: 412, tone: "draft" },
		seen: true,
	},
	{
		n: 20,
		title: "Write the upgrade notes",
		state: st("working"),
		ago: 0,
		say: "Writing the retry section.",
	},
	{
		n: 21,
		title: "Rotate the staging secrets",
		state: st("approval"),
		ago: 2,
		say: "Needs to write the vault.",
	},
	{
		n: 22,
		title: "Why is the build cache cold?",
		state: st("working"),
		ago: 0,
		say: "Comparing cache keys.",
	},
	{
		n: 23,
		title: "Docs cleanup",
		state: st("done"),
		ago: 45,
		say: "Removed 12 dead links.",
	},
	{
		n: 24,
		title: "Profile the search endpoint",
		state: st("failed"),
		ago: 26,
		say: "",
		error: "The profiler could not attach.",
		seen: true,
	},
	{
		n: 25,
		title: "Investigate latency regression",
		state: st("blocked", { paused: true }),
		ago: 33,
		say: "Automatic updates paused.",
	},
	{
		n: 41,
		title: "Raise the checkout timeout",
		state: st("blocked", { host: "disk_full" }),
		ago: 4,
		say: "",
		error: "No disk space left to check out folder ~/src/shop.",
	},
	{
		n: 42,
		title: "Split the orders migration",
		state: st("stopped"),
		ago: 12,
		say: "Two of five steps are in.",
		held: 2,
	},
	...Array.from({ length: 8 }, (_, i) => ({
		n: 26 + i,
		title: `Plan step ${i + 1}`,
		state: st("done"),
		ago: 95 + i,
		say: "Done.",
		seen: true,
	})),
	...Array.from({ length: 7 }, (_, i) => ({
		n: 34 + i,
		title: `Old: housekeeping ${i + 1}`,
		state: st("done"),
		ago: 4000 + i * 900,
		say: "Done.",
		seen: true,
		settled: true,
	})),
];

const BRANCHES = [
	"fix/checkout-pool-size",
	"feat/orders-index-restore-concurrently",
	"agent/flaky-payments-retry",
];

// Three projects and some threads with none, so the list shows each badge form (monogram, logo, none).
const PROJECTS = [
	null,
	"acme/checkout",
	"acme/payments",
	"booklogr/api",
] as const;
const projectOf = (n: number) => PROJECTS[n % PROJECTS.length];
const repoId = (name: string) => `repo-${name.replace("/", "-")}`;
/** acme/checkout has a logo; the others draw their monogram. */
export const GALLERY_PROJECT_ICONS: ProjectFaces = new Map([
	[
		repoId("acme/checkout"),
		{
			iconUrl: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#2f6f8f"/><circle cx="8" cy="8" r="4" fill="#fff"/></svg>')}`,
		},
	],
]);

function row(f: Fx): ThreadRow {
	const project = projectOf(f.n);
	const starter = f.parent ? FX.find((x) => x.n === f.parent) : undefined;
	return {
		id: uuid(f.n),
		incidentId: null,
		serviceId: null,
		scheduleId: null,
		repositoryId: project ? repoId(project) : null,
		subject: project ? "project" : "none",
		status:
			f.state.status === "working"
				? "running"
				: f.state.status === "failed"
					? "failed"
					: "completed",
		kind: "chat",
		title: f.title,
		accessLevel: "supervised",
		harness: f.n % 5 === 0 ? "codex" : "claude-code",
		model: f.n % 5 === 0 ? "gpt-6.1" : "claude-opus-5-5",
		// Every other thread works on a branch; the running ones also have a change request (#1105).
		branch: f.n % 2 === 1 ? BRANCHES[f.n % BRANCHES.length] : null,
		effort: null,
		startedAt: ago(f.ago + 20),
		completedAt: null,
		summary: null,
		rootCause: null,
		rootCauseCategory: null,
		error: f.error ?? null,
		awaitingApprovalAt: null,
		origin: "local",
		schemaVersion: 1,
		createdAt: ago(f.ago + 30),
		updatedAt: ago(f.ago),
		section: f.settled ? "settled" : "active",
		lastActivityAt: ago(f.ago),
		lastVisitedAt: f.seen ? ago(f.ago - 1) : null,
		settledAt: f.settled ? ago(f.ago - 1) : null,
		unseen: !f.seen,
		latestText: f.say || null,
		projectName: project,
		titleSetBy: "agent",
		serviceName: null,
		waitingAsk: null,
		limit: f.limit ?? null,
		paused: f.state.paused ? { reason: "ceiling", since: ago(f.ago) } : null,
		startedBy: starter
			? {
					id: uuid(starter.n),
					title: starter.title,
					link: `/threads/${uuid(starter.n)}`,
					via: "agent",
				}
			: null,
		state: f.state,
		line: { waiting: f.held ?? 0, paused: !!f.held },
		pinnedAt: f.pinned ? ago(1) : null,
		archivedAt: null,
		...(f.pr
			? { pr: f.pr }
			: f.state.status === "working"
				? { pr: { number: 400 + f.n, tone: "failing", count: 2 } }
				: f.state.status === "limited"
					? { pr: { number: 400 + f.n, tone: "draft" } }
					: {}),
	} as ThreadRow;
}

function units(): ThreadUnit[] {
	return FX.map(row).map((t) => ({
		section: t.section === "settled" ? "settled" : "active",
		threads: [t],
	}));
}

const ask = (
	n: number,
	kind: "permission" | "question",
	title: string,
	command?: string,
): RowAskEntry => ({
	ended: false,
	accessLevel: "supervised",
	ask: {
		askId: uuid(900 + n),
		threadId: uuid(n),
		kind,
		requiresHost: false,
		source: { kind: "agent" },
		title,
		openedAt: ago(4),
		...(kind === "permission"
			? {
					permission: {
						toolKind: "execute",
						command,
						pattern: "kubectl rollout *",
						identity: "x",
						options: [],
					},
				}
			: {
					questions: [
						{
							id: "q",
							prompt: title,
							multiSelect: false,
							allowOther: false,
							options: [
								{ id: "a", label: "The pool commit" },
								{ id: "b", label: "The retry commit" },
							],
						},
					],
				}),
	} as PendingAsk,
});

const ASKS = new Map<string, RowAskEntry[]>([
	[
		uuid(2),
		[
			ask(
				2,
				"permission",
				"Run kubectl",
				"kubectl rollout restart deploy/checkout -n prod",
			),
		],
	],
	[uuid(6), [ask(6, "question", "Which commit changed maxIdle?")]],
	[uuid(12), [ask(12, "question", "Run it with the race detector on?")]],
	[
		uuid(21),
		[
			ask(
				21,
				"permission",
				"Run vault",
				"vault kv put secret/staging/api key=@new-key.txt",
			),
		],
	],
]);

/** The sidebar's list with the list's project logos, as ThreadList provides them. */
function GalleryList(props: ComponentProps<typeof ThreadListView>) {
	return (
		<RowProjectIcons.Provider value={GALLERY_PROJECT_ICONS}>
			<ThreadListView {...props} />
		</RowProjectIcons.Provider>
	);
}

const MODEL = threadList(units(), undefined, 7);
/** The 40-thread fixture, for Home's Needs you in the attention gallery. */
export const LIST_FIXTURE = { model: MODEL, asks: ASKS, now: NOW };

/** The header's status label in each state with a reason; the reason is a hover hint there, so it is spelt out beside it. */
const LABELS: {
	info: ThreadStatusInfo;
	kind?: ComponentProps<typeof StatusLabel>["kind"];
}[] = [
	{ info: st("working") },
	{ info: st("working", { quietSince: ago(12) }) },
	{
		info: st("waiting", {
			waitingOn: { kind: "pr", number: 331, until: "checks_done" },
		}),
	},
	{
		info: st("waiting", {
			waitingOn: { kind: "cron", schedule: "0 9 * * 1-5", nextAt: null },
		}),
	},
	{ info: st("limited", { mode: "usage_limit" }) },
	{ info: st("blocked", { mode: "key_rejected" }) },
	{ info: st("blocked", { host: "disk_full" }) },
	{ info: st("blocked", { paused: true }) },
	{ info: st("interrupted", { cause: "restart" }) },
	{ info: st("stopped") },
	{
		info: st("stopped", {
			stoppedBy: { by: "app", id: "app-claude", name: "Claude Code" },
		}),
	},
	{
		info: st("stopped", {
			stoppedBy: {
				by: "thread",
				id: fixtureId("t-1"),
				title: "Fix the flaky test",
			},
		}),
	},
	{ info: st("failed") },
	{ info: st("done"), kind: "settled" },
];

/** The thread list, statuses, a row's ask and the thread menu (#1101 categories 1, 2, 8, 20). */
function StatusLabels() {
	useCronWords();
	return (
		<ul
			className="m-0 grid list-none gap-1.5 p-0 text-body"
			data-kit-state="status-labels"
		>
			{LABELS.map(({ info, kind }) => (
				<li
					key={JSON.stringify([info, kind])}
					className="flex min-w-0 items-center gap-3"
				>
					<StatusLabel info={info} now={NOW} kind={kind} />
					<span className="min-w-0 truncate text-meta text-text-3">
						{infoReason(info, NOW) ?? "No reason"}
					</span>
				</li>
			))}
		</ul>
	);
}

export const listGallery: GallerySection[] = [
	{
		id: "thread-statuses",
		title: "Thread statuses: word, shape and colour",
		render: () => (
			<ul className="flex flex-wrap gap-4" data-testid="gallery-statuses">
				{THREAD_STATUSES.map((s) => (
					<li key={s} className="flex items-center gap-1.5 text-body">
						<StatusMark status={s} />
						<span {...fact("status")}>{statusWord(s)}</span>
					</li>
				))}
			</ul>
		),
	},
	{
		id: "thread-status-labels",
		title: "The header's status label: each status with its reason",
		render: () => <StatusLabels />,
	},
	{
		id: "thread-list-started",
		title: "Thread list, 40 threads flat, 12 started by agents",
		render: () => (
			<div
				className="w-[300px] bg-surface-1 py-2"
				data-testid="gallery-list-collapsed"
				data-kit-state="list-rows"
			>
				<GalleryList
					model={MODEL}
					asks={ASKS}
					now={NOW}
					currentId={null}
					onSettle={() => {}}
				/>
			</div>
		),
	},
	{
		id: "thread-list-settled",
		title: "Thread list, Settled open, a started thread selected",
		render: () => (
			<div
				className="w-[300px] bg-surface-1 py-2"
				data-testid="gallery-list-expanded"
				data-kit-state="list-rows-settled"
			>
				<GalleryList
					model={MODEL}
					asks={ASKS}
					now={NOW}
					currentId={uuid(3)}
					onSettle={() => {}}
					settledOpen
				/>
			</div>
		),
	},
	{
		id: "started-by-mark",
		title: "Started-by mark: started by a thread's agent, or forked from it",
		render: () => (
			<ul
				className="flex flex-col gap-2 text-body"
				data-testid="gallery-started-by"
			>
				{(["agent", "fork"] as const).map((via) => {
					const by = { title: "Checkout 502s after deploy", via };
					return (
						<li key={via} className="flex items-center gap-1.5">
							<StartedByMark by={by} />
							<span className="text-text-2">{startedByLabel(by)}</span>
						</li>
					);
				})}
			</ul>
		),
	},
	{
		id: "thread-list-by-starter",
		title: "Thread list kept to one starter's threads (?by=)",
		render: () => (
			<div
				className="w-[300px] bg-surface-1 py-2"
				data-testid="gallery-list-by-starter"
			>
				<GalleryList
					model={MODEL}
					asks={ASKS}
					now={NOW}
					currentId={null}
					onSettle={() => {}}
					filter={(n) => n.thread.startedBy?.id === uuid(11)}
				/>
			</div>
		),
	},
	{
		id: "thread-list-filter",
		title: "What the thread list is kept to: a project, a long name, a thread",
		render: () => (
			<div className="w-[300px] bg-surface-1 p-2">
				<ListFilter
					testId="gallery-filter-project"
					mark={<FolderGit2 aria-hidden className="size-4" />}
					title="shop"
					onClear={() => {}}
				/>
				<ListFilter
					testId="gallery-filter-long"
					mark={<FolderGit2 aria-hidden className="size-4" />}
					title="payments-platform/checkout-service-and-ledger-reconciliation"
					onClear={() => {}}
				/>
				<ListFilter
					testId="gallery-filter-thread"
					mark={<StartedByMark by={{ title: "Plan the week", via: "agent" }} />}
					title="Plan the week"
					onClear={() => {}}
				/>
			</div>
		),
	},
	{
		id: "thread-menu",
		title: "Row menu: Rename, Pin, Archive, Settle",
		render: () => (
			<div
				className="flex h-[220px] justify-end"
				data-testid="gallery-thread-menu"
			>
				<ThreadMenu thread={row(FX[2] as Fx)} where="row" onSettle={() => {}} />
			</div>
		),
	},
	{
		id: "thread-header-menu",
		title: "Header menu: Rename, Settle, Archive, Delete",
		render: () => (
			<div className="flex h-[200px] justify-end">
				<ThreadMenu thread={row(FX[2] as Fx)} onSettle={() => {}} defaultOpen />
			</div>
		),
	},
	{
		id: "thread-result-menu",
		title: "A palette result's actions (Alt+Enter)",
		render: () => (
			<div className="flex h-[300px] justify-start">
				<SurfaceMore id="thread.result" ctx={RESULT_CTX} open align="start" />
			</div>
		),
	},
];

const noop = () => {};
const RESULT_CTX: ThreadCtx = {
	id: "t-pal",
	rename: noop,
	nameAgain: noop,
	togglePin: async () => {},
	toggleArchive: noop,
	settle: noop,
	open: noop,
	openWithPanel: noop,
	copyTranscript: noop,
	copyLink: noop,
	fork: noop,
	aside: noop,
	facts: { is: { settleable: true, standalone: true } },
};
