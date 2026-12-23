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
import type { ComponentProps } from "react";
import { fact } from "@/components/kit/fact";
import { StartedByMark, startedByLabel } from "@/components/kit/MarkBadges";
import { statusWord } from "@/components/kit/Status";
import { SurfaceMore } from "@/components/kit/Surface";
import type { IncidentCtx } from "@/components/run/incident.actions";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { RowProjectIcons } from "@/components/shell/RowLines";
import { ThreadMenu } from "@/components/shell/ThreadMenu";
import {
	StatusLabel,
	StatusMark,
	ThreadTreeView,
} from "@/components/shell/ThreadTree";
import type { ThreadCtx } from "@/components/shell/thread.actions";
import { threadList } from "@/lib/thread-list";
import { infoReason } from "@/lib/thread-status";
import { familyStudy } from "./gallery.family";
import { tasksGallery } from "./gallery.tasks";
import type { GallerySection } from "./gallery";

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

/** Three families to depth 3 and one lone thread, in mixed states: the F2 nesting candidates' data. */
const FAMILY_FX: Fx[] = [
	{ n: 101, title: "Ship the billing export", state: st("working"), ago: 2, say: "Waiting on the CSV writer", seen: true },
	{ n: 102, parent: 101, title: "Write the CSV writer", state: st("working"), ago: 1, say: "Streaming rows in batches", seen: true },
	{ n: 103, parent: 102, title: "Test quoted fields", state: st("done"), ago: 9, say: "All 14 cases pass", seen: true },
	{ n: 104, parent: 102, title: "Benchmark a million rows", state: st("question"), ago: 4, say: "Which machine size?" },
	{ n: 105, parent: 104, title: "Profile the gzip step", state: st("failed"), ago: 6, say: "", error: "Profiler exited 137" },
	{ n: 106, parent: 101, title: "Update the export docs", state: st("done"), ago: 15, say: "Docs updated", seen: true },
	{ n: 110, title: "Upgrade the date library", state: st("waiting"), ago: 3, say: "Waiting on the timezone tests", seen: true },
	{ n: 111, parent: 110, title: "Fix the timezone tests", state: st("working"), ago: 2, say: "Two of five fixed", seen: true },
	{ n: 112, parent: 111, title: "Find the flaky DST test", state: st("working"), ago: 1, say: "Bisecting the fixtures", seen: true },
	{ n: 113, parent: 112, title: "Re-run on a UTC runner", state: st("approval"), ago: 2, say: "Run the suite on a new runner?" },
	{ n: 114, parent: 110, title: "Check the bundle size", state: st("done"), ago: 20, say: "Smaller by 4 kB", seen: true },
	{ n: 120, title: "Review the open pull requests", state: st("done"), ago: 30, say: "Three reviewed", seen: true },
	{ n: 121, parent: 120, title: "Review #482", state: st("done"), ago: 35, say: "Approved", seen: true },
	{ n: 122, parent: 120, title: "Review #486", state: st("failed"), ago: 33, say: "", error: "Checkout failed" },
	{ n: 123, parent: 120, title: "Review #491", state: st("working"), ago: 1, say: "Reading the diff", seen: true },
	{ n: 130, title: "Rename the settings keys", state: st("working"), ago: 5, say: "Renaming in 12 files", seen: true },
];
export const familyModel = () =>
	threadList(
	FAMILY_FX.map((f) => row(f, FAMILY_FX)).map((t) => ({
		section: "active",
		incident: null,
		threads: [t],
	})),
	undefined,
	0,
);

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
export const GALLERY_PROJECT_ICONS: ReadonlyMap<string, string> = new Map([
	[
		repoId("acme/checkout"),
		`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#2f6f8f"/><circle cx="8" cy="8" r="4" fill="#fff"/></svg>')}`,
	],
]);

function row(f: Fx, all: readonly Fx[] = FX): ThreadRow {
	const project = projectOf(f.n);
	const starter = f.parent ? all.find((x) => x.n === f.parent) : undefined;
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
	return FX.map((f) => row(f)).map((t) => ({
		section: t.section === "settled" ? "settled" : "active",
		incident: null,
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

/** The sidebar's tree with the list's project logos, as ThreadList provides them. */
function GalleryTree(props: ComponentProps<typeof ThreadTreeView>) {
	return (
		<RowProjectIcons.Provider value={GALLERY_PROJECT_ICONS}>
			<ThreadTreeView {...props} />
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
	{ info: st("failed") },
	{ info: st("done"), kind: "settled" },
];

/** The thread list, statuses, a row's ask and the thread menu (#1101 categories 1, 2, 8, 20). */

const familyFrame = (
	id: string,
	props: Partial<ComponentProps<typeof ThreadTreeView>>,
) => (
	<div className="w-[280px] bg-surface-1 py-2" data-testid={`gallery-${id}`}>
		<GalleryTree
			model={familyModel()}
			asks={new Map()}
			now={NOW}
			currentId={null}
			onSettle={() => {}}
			{...props}
		/>
	</div>
);
const FAMILY_OPEN = [101, 102, 104, 110, 111, 112, 120].map(uuid);

export const listGallery: GallerySection[] = [
	...familyStudy,
	...tasksGallery,
	{
		id: "f2-sidebar-today",
		title: "F2 today: three families, flat siblings",
		render: () => familyFrame("f2-sidebar-today", {}),
	},
	{
		id: "f2-sidebar-groups",
		title: "F2 candidate R: one-level groups under the top starter",
		render: () => familyFrame("f2-sidebar-groups", { family: "nested" }),
	},
	{
		id: "f2-sidebar-tree-closed",
		title: "F2 candidate 1A: tree, every family closed, worst state below on the toggle",
		render: () => familyFrame("f2-sidebar-tree-closed", { family: "tree" }),
	},
	{
		id: "f2-sidebar-tree-open",
		title: "F2 candidate 1A: tree, families open to depth 3",
		render: () =>
			familyFrame("f2-sidebar-tree-open", {
				family: "tree",
				familyOpen: FAMILY_OPEN,
			}),
	},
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
		render: () => (
			<ul
				className="m-0 grid list-none gap-1.5 p-0 text-body"
				data-kit-state="status-labels"
			>
				{LABELS.map(({ info, kind }) => {
					const reason = infoReason(info, NOW);
					return (
						<li
							key={JSON.stringify([info, kind])}
							className="flex min-w-0 items-center gap-3"
						>
							<StatusLabel info={info} now={NOW} kind={kind} />
							<span className="min-w-0 truncate text-meta text-text-3">
								{reason ?? "No reason"}
							</span>
						</li>
					);
				})}
			</ul>
		),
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
				<GalleryTree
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
				<GalleryTree
					model={MODEL}
					asks={ASKS}
					now={NOW}
					currentId={uuid(3)}
					onSettle={() => {}}
					expandAll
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
				<GalleryTree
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
		title: "Header menu: Rename, Settle, Archive",
		render: () => (
			<div className="flex h-[200px] justify-end">
				<ThreadMenu thread={row(FX[2] as Fx)} onSettle={() => {}} defaultOpen />
			</div>
		),
	},
	{
		id: "incident-header-menu",
		title: "An incident page's ⋯: details, new runs and the report's export",
		render: () => (
			<div className="flex justify-end" style={{ height: 520 }}>
				<SurfaceMore id="incident.header" ctx={INCIDENT_CTX} open align="end" />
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
/** A standalone, unpinned thread that can settle. */
const INCIDENT_CTX: IncidentCtx = {
	id: "gallery-incident",
	toggleDetails: noop,
	detailsLabel: "Run details",
	newConversation: noop,
	investigateAgain: noop,
	exportReport: noop,
	openMerged: noop,
	facts: {
		is: {
			hasRun: true,
			canInvestigateAgain: true,
			hasReport: true,
		},
	},
};

const RESULT_CTX: ThreadCtx = {
	rename: noop,
	nameAgain: noop,
	togglePin: noop,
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
