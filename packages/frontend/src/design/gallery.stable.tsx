// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	GitAccess,
	Investigation,
	ProjectImportScan,
	Schedule,
	ScheduleTick,
	ThreadStatus,
	ThreadStatusInfo,
} from "@prismalens/contracts";
import { ListGrid } from "@/components/kit/ListCard";
import { ImportList } from "@/components/projects/ImportProjects";
import {
	GitAccessLine,
	ProjectThreads,
} from "@/components/projects/ProjectPage";
import { HostOnlyNote } from "@/components/schedules/HostOnlyNote";
import {
	Facts,
	LatestNote,
	ScheduleHeader,
	TickRow,
} from "@/components/schedules/ScheduleParts";
import { ScheduleRow } from "@/components/schedules/SchedulesSection";
import { Empty } from "@/components/shared/State";
import { WelcomeFrame } from "@/components/welcome/Welcome";
import { PairView } from "@/routes/pair";
import type { GallerySection } from "./gallery";

/** Projects, Schedules, Welcome and Pair: the screens that stay as they are (UXMAP lane C). */

const noop = () => {};
const MIN = 60_000;
const NOW = Date.parse("2026-11-05T12:00:00Z");
const at = (m: number) => new Date(NOW + m * MIN).toISOString();

// --- Pair ---------------------------------------------------------------

const idle = { isError: false, error: null };
const refused = (reason: string) => ({
	isError: true,
	error: Object.assign(new Error(`This link is ${reason}.`), {
		data: { reason },
	}),
});

// Returns only the render: each section names its id as a literal, the one the registry reads.
const pair =
	(
		id: string,
		token: string,
		redeem: { isError: boolean; error: Error | null },
		operatorReason?: string,
	): GallerySection["render"] =>
	() => (
		// PairView paints a fixed full-page shell; a transformed box keeps it in its card.
		<div
			className="relative h-[420px] overflow-hidden [transform:translateZ(0)]"
			data-testid={`gallery-${id}`}
		>
			<PairView token={token} operatorReason={operatorReason} redeem={redeem} />
		</div>
	);

// --- Welcome --------------------------------------------------------------

/** A slow machine: every reader cut short, nothing found (seen on a cold start). */
const TIMED_OUT: ProjectImportScan = {
	candidates: [],
	agents: [
		{
			agent: "opencode",
			name: "OpenCode",
			state: "none",
			found: 0,
			cutShort: false,
		},
		{
			agent: "claude-code",
			name: "Claude Code",
			state: "found",
			found: 0,
			cutShort: true,
		},
		{
			agent: "codex",
			name: "Codex",
			state: "found",
			found: 0,
			cutShort: true,
		},
	],
	dropped: { otherDrives: 2, notInTime: 2, overLimit: 0 },
} as unknown as ProjectImportScan;

// --- Schedules ------------------------------------------------------------

const run = (
	p: Partial<NonNullable<ScheduleTick["run"]>>,
): NonNullable<ScheduleTick["run"]> => ({
	id: "r-fixture",
	status: "completed",
	summary: null,
	error: null,
	startedAt: at(-40),
	completedAt: at(-35),
	incidentId: null,
	incidentNumber: null,
	unseen: false,
	limit: null,
	...p,
});

const tick = (
	id: string,
	minutesAgo: number,
	p: Partial<ScheduleTick>,
): ScheduleTick => ({
	id,
	scheduledFor: at(-minutesAgo),
	decidedAt: at(-minutesAgo),
	outcome: "started",
	reason: null,
	missedCount: 0,
	missedOverflow: false,
	run: run({ id: `r-${id}`, startedAt: at(-minutesAgo) }),
	...p,
});

/** Every outcome a slot can have, newest first, as the schedule page lists them. */
const EVERY_TICK: [ScheduleTick, ThreadStatusInfo?][] = [
	[
		tick("running", 2, {
			run: run({ id: "r1", status: "running", completedAt: null }),
		}),
	],
	[
		tick("pending", 5, {
			outcome: "run_now",
			run: run({
				id: "r2",
				status: "pending",
				startedAt: null,
				completedAt: null,
			}),
		}),
	],
	[
		tick("asks", 8, {
			run: run({ id: "r3", status: "running", completedAt: null }),
		}),
		{ status: "approval" } as ThreadStatusInfo,
	],
	[
		tick("done", 120, {
			run: run({
				id: "r4",
				summary: "Two flaky tests in checkout; opened a fix.",
				unseen: true,
			}),
		}),
	],
	[tick("done-quiet", 240, { run: run({ id: "r5", summary: null }) })],
	[
		tick("failed", 360, {
			run: run({
				id: "r6",
				status: "failed",
				summary: null,
				error: "The agent exited with code 1",
			}),
		}),
	],
	[
		tick("limited", 480, {
			run: run({
				id: "r7",
				status: "failed",
				summary: null,
				error: "Usage limit reached",
				limit: { resetsAt: at(90) },
			}),
		}),
		{ status: "limited", mode: "usage_limit" } as ThreadStatusInfo,
	],
	[
		tick("stopped", 600, {
			run: run({ id: "r8", status: "cancelled", summary: null }),
		}),
	],
	[
		tick("late", 720, {
			outcome: "late_started",
			reason: "asleep",
			decidedAt: at(-700),
			run: run({ id: "r9" }),
		}),
	],
	[tick("missed-asleep", 840, { outcome: "missed_asleep", run: null })],
	[
		tick("missed-off", 960, {
			outcome: "missed_off",
			missedCount: 3,
			run: null,
		}),
	],
	[
		tick("missed-late", 1080, {
			outcome: "missed_late",
			missedOverflow: true,
			run: null,
		}),
	],
	[tick("overlap", 1200, { outcome: "skipped_overlap", run: null })],
	[
		tick("not-ready", 1320, {
			outcome: "skipped_agent_not_ready",
			reason: "Claude Code needs a sign-in",
			run: null,
		}),
	],
	[tick("bindings", 1440, { outcome: "skipped_bindings_changed", run: null })],
	[tick("busy", 1560, { outcome: "expired_host_busy", run: null })],
];

const schedule = (p: Partial<Schedule>): Schedule => ({
	id: "s-fixture",
	name: "Nightly dependency check",
	serviceId: null,
	repositoryId: "p1",
	runbook: null,
	brief: "Check for outdated dependencies and open a PR.",
	recurrence: { type: "interval", everyMinutes: 1440, anchorAt: at(-6000) },
	harness: "claude-code",
	model: "claude-haiku-5-5",
	effort: null,
	accessLevel: null,
	report: true,
	whenAsks: "decide",
	missedPolicy: "run_once",
	catchUpMinutes: 60,
	subject: "project",
	serviceName: "",
	repositoryName: "acme/checkout",
	alwaysAllow: [],
	description: "Every day",
	shape: "interval",
	enabled: true,
	pausedReason: null,
	nextRunAt: at(300),
	lastTick: EVERY_TICK[3][0],
	liveRunId: null,
	unreadRuns: 0,
	revision: 1,
	createdAt: at(-6000),
	updatedAt: at(-60),
	...p,
});

const MANY_SCHEDULES = Array.from({ length: 15 }, (_, i) =>
	schedule({
		id: `s-many-${i}`,
		name:
			i === 0
				? "Weekly review of every open pull request across the checkout, billing and identity services before the Monday planning meeting"
				: `Schedule ${i + 1}`,
		lastTick: EVERY_TICK[i % EVERY_TICK.length][0],
		enabled: i % 5 !== 4,
		unreadRuns: i % 3,
	}),
);

// --- Projects -------------------------------------------------------------

const thread = (
	id: string,
	title: string | null,
	status: Investigation["status"],
): Investigation =>
	({ id: `t-${id}`, title, status }) as unknown as Investigation;

const THREADS: [Investigation, ThreadStatus][] = [
	[
		thread("ask", "Should the migration drop the old column?", "running"),
		"question",
	],
	[
		thread("approval", "Run the e2e suite against staging", "running"),
		"approval",
	],
	[thread("running", "Fix the flaky checkout test", "running"), "working"],
	[thread("pending", "Bump the lockfile", "pending"), "waiting"],
	[thread("done", "Explain how refunds are retried", "completed"), "done"],
	[thread("failed", "Upgrade the payment SDK", "failed"), "failed"],
	[thread("stopped", "Draft the release notes", "cancelled"), "stopped"],
	[thread("untitled", null, "completed"), "done"],
	[
		thread(
			"long",
			"Investigate why the nightly import sometimes writes duplicate rows into the ledger table when two workers pick up the same batch",
			"completed",
		),
		"done",
	],
];
const statusOf = new Map(THREADS.map(([t, s]) => [t.id, s]));
const MANY_THREADS = Array.from({ length: 50 }, (_, i) =>
	thread(`many-${i}`, `Thread ${i + 1}`, i % 4 === 0 ? "running" : "completed"),
);

const access = (p: Partial<GitAccess>): GitAccess => ({
	state: "ready",
	host: "github.com",
	account: "dana",
	via: "gh",
	...p,
});

const headerCtx = (editable: boolean) => ({
	href: "/schedules/s1",
	open: noop,
	runNow: noop,
	setEnabled: noop,
	edit: noop,
	duplicate: noop,
	remove: noop,
	facts: { is: { enabled: true, editable, busy: false, page: true } },
});

export const stableGallery: GallerySection[] = [
	{
		id: "pair-pairing",
		title: "Pair: redeeming a link",
		render: pair("pair-pairing", "fixture-token", idle),
	},
	{
		id: "pair-nothing",
		title: "Pair: opened with no link",
		render: pair("pair-nothing", "", idle),
	},
	{
		id: "pair-revoked",
		title: "Pair: this device was revoked",
		render: pair("pair-revoked", "", idle, "revoked"),
	},
	{
		id: "pair-used",
		title: "Pair: the link was used",
		render: pair("pair-used", "t", refused("used")),
	},
	{
		id: "pair-expired",
		title: "Pair: the link expired",
		render: pair("pair-expired", "t", refused("expired")),
	},
	{
		id: "pair-invalid",
		title: "Pair: the link is not valid",
		render: pair("pair-invalid", "t", refused("invalid")),
	},
	{
		id: "pair-error",
		title: "Pair: the server failed",
		render: pair("pair-error", "t", {
			isError: true,
			error: new Error("PrismaLens is not answering."),
		}),
	},
	{
		id: "welcome-timed-out",
		title: "Welcome: the scan ran out of time, nothing found",
		render: () => (
			<div className="bg-canvas px-4" data-testid="gallery-welcome-timed-out">
				<WelcomeFrame
					names="OpenCode, Claude Code and Codex"
					onSkip={noop}
					showSkip={false}
				>
					<ImportList
						data={TIMED_OUT}
						picked={new Set()}
						setPicked={noop}
						filter=""
						setFilter={noop}
						pending={false}
						error={null}
						onAdd={noop}
						onChooseFolder={noop}
						doneAction={{ label: "Open PrismaLens", onClick: noop }}
					/>
				</WelcomeFrame>
			</div>
		),
	},
	{
		id: "schedules-empty",
		title: "Schedules: none yet",
		render: () => <Empty text="No schedules yet" />,
	},
	{
		id: "schedules-view-only",
		title: "Schedules on a paired device: view only",
		render: () => (
			<div className="grid gap-3">
				<HostOnlyNote hostName="dana-laptop" />
				<ListGrid label="Schedules">
					<ScheduleRow schedule={schedule({})} canEdit={false} />
				</ListGrid>
			</div>
		),
	},
	{
		id: "schedules-paused",
		title: "Schedules: paused by hand, and paused by PrismaLens with why",
		render: () => (
			<ListGrid label="Schedules">
				<ScheduleRow
					schedule={schedule({ id: "p1", enabled: false })}
					canEdit
				/>
				<ScheduleRow
					schedule={schedule({
						id: "p2",
						enabled: false,
						pausedReason: "Paused: its repositories or notes changed",
						lastTick: EVERY_TICK[14][0],
					})}
					canEdit
				/>
			</ListGrid>
		),
	},
	{
		id: "schedules-many",
		title: "Schedules: 15, one long name, every last result",
		render: () => (
			<ListGrid label="Schedules">
				{MANY_SCHEDULES.map((s) => (
					<ScheduleRow key={s.id} schedule={s} canEdit />
				))}
			</ListGrid>
		),
	},
	{
		id: "schedule-facts",
		title: "Schedule page facts: Runs, When, Agent, If missed",
		render: () => (
			<div className="@container grid gap-3">
				<Facts schedule={schedule({})} />
				<Facts
					schedule={schedule({
						enabled: false,
						missedPolicy: "skip",
						subject: "none",
						repositoryName: null,
						model: null,
					})}
				/>
			</div>
		),
	},
	{
		id: "schedule-latest-note",
		title: "Schedule page: the last run failed, and ran late after sleep",
		render: () => (
			<div className="grid gap-3">
				<LatestNote
					tick={EVERY_TICK[5][0]}
					schedule={schedule({})}
					canEdit
					onRun={noop}
				/>
				<LatestNote
					tick={EVERY_TICK[8][0]}
					schedule={schedule({})}
					canEdit
					onRun={noop}
				/>
			</div>
		),
	},
	{
		id: "schedule-header",
		title: "Schedule page header: may edit, a run in flight, and view only",
		render: () => (
			<div className="grid gap-3">
				<ScheduleHeader
					name="Nightly dependency audit"
					ctx={headerCtx(true)}
					canEdit
					running={false}
				/>
				<ScheduleHeader
					name="A schedule whose name runs far past the width of the header row it sits in"
					ctx={headerCtx(true)}
					canEdit
					running
				/>
				<ScheduleHeader
					name="Nightly dependency audit"
					ctx={headerCtx(false)}
					canEdit={false}
					running={false}
				/>
			</div>
		),
	},
	{
		id: "schedule-ticks",
		title: "Schedule page runs: every slot outcome",
		render: () => (
			<div className="@container flex flex-col">
				{EVERY_TICK.map(([t, info]) => (
					<TickRow key={t.id} tick={t} info={info} />
				))}
			</div>
		),
	},
	{
		id: "project-git-access",
		title: "Project page: Git access, each state",
		render: () => (
			<div className="grid gap-3">
				<GitAccessLine
					pending
					failed={false}
					fetching={false}
					access={undefined}
					onRefresh={noop}
				/>
				<GitAccessLine
					pending={false}
					failed
					fetching={false}
					access={undefined}
					onRefresh={noop}
				/>
				<GitAccessLine
					pending={false}
					failed={false}
					fetching={false}
					access={access({})}
					onRefresh={noop}
				/>
				<GitAccessLine
					pending={false}
					failed={false}
					fetching={false}
					access={access({
						state: "signed-out",
						account: undefined,
						fix: "Run gh auth login",
					})}
					onRefresh={noop}
				/>
				<GitAccessLine
					pending={false}
					failed={false}
					fetching={false}
					access={access({ state: "public", account: undefined })}
					onRefresh={noop}
				/>
				<GitAccessLine
					pending={false}
					failed={false}
					fetching={false}
					access={{ state: "local" }}
					onRefresh={noop}
				/>
			</div>
		),
	},
	{
		id: "project-threads",
		title: "Project page threads: every status, untitled, long title",
		render: () => (
			<ProjectThreads
				rows={THREADS.map(([t]) => t)}
				loading={false}
				error={null}
				onRetry={noop}
				statusOf={(t) => statusOf.get(t.id) ?? "done"}
			/>
		),
	},
	{
		id: "project-threads-states",
		title: "Project page threads: loading, failed, none",
		render: () => (
			<div className="grid gap-4">
				<ProjectThreads
					rows={[]}
					loading
					error={null}
					onRetry={noop}
					statusOf={() => "done"}
				/>
				<ProjectThreads
					rows={[]}
					loading={false}
					error={new Error("PrismaLens is not answering.")}
					onRetry={noop}
					statusOf={() => "done"}
				/>
				<ProjectThreads
					rows={[]}
					loading={false}
					error={null}
					onRetry={noop}
					statusOf={() => "done"}
				/>
			</div>
		),
	},
	{
		id: "project-threads-many",
		title: "Project page threads: the 50 the page lists, with no count or more",
		render: () => (
			<ProjectThreads
				rows={MANY_THREADS}
				loading={false}
				error={null}
				onRetry={noop}
				statusOf={(t) => (t.status === "running" ? "working" : "done")}
			/>
		),
	},
];
