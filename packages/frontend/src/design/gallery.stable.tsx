// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CronJob,
	GitAccess,
	ProjectImportScan,
	Schedule,
} from "@prismalens/contracts";
import { ImportList } from "@/components/projects/ImportProjects";
import { GitAccessLine } from "@/components/projects/ProjectPage";
import { HostOnlyNote } from "@/components/schedules/HostOnlyNote";
import { SchedulesList } from "@/components/schedules/SchedulesSection";
import { SentDays } from "@/components/schedules/SentHistory";
import { ofSchedule, ofThreadSchedule } from "@/components/schedules/scheduled";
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

const schedule = (p: Partial<Schedule>): Schedule => ({
	id: "s-fixture",
	name: "Nightly dependency check",
	repositoryId: "p1",
	brief: "Check for outdated dependencies and open a PR.",
	recurrence: { type: "interval", everyMinutes: 1440, anchorAt: at(-6000) },
	harness: "claude-code",
	model: "claude-haiku-5-5",
	effort: null,
	accessLevel: null,
	whenAsks: "decide",
	missedPolicy: "run_once",
	catchUpMinutes: 60,
	subject: "project",
	repositoryName: "acme/checkout",
	alwaysAllow: [],
	description: "Every day",
	shape: "interval",
	enabled: true,
	pausedReason: null,
	nextRunAt: at(300),
	lastTick: null,
	liveRunId: null,
	waitsFor: null,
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
		enabled: i % 5 !== 4,
	}),
);

const inThread = (p: Partial<CronJob>, title = "Fix the checkout timeout") =>
	ofThreadSchedule({
		threadId: "t1",
		title,
		repositoryId: null,
		repositoryName: null,
		description: "Every day at 17:00",
		job: {
			id: "j1",
			name: "Write the daily summary",
			schedule: "0 17 * * *",
			recurrence: { type: "cron", expr: "0 17 * * *", timezone: "UTC" },
			missedPolicy: "run_once",
			prompt: "Sum up what changed in this thread today, in five lines.",
			recurring: true,
			createdBy: "user",
			skipIfBusy: false,
			paused: null,
			next: at(400),
			expires: null,
			pending: false,
			lastFiredAt: null,
			skipped: 0,
			createdAt: at(-6000),
			...p,
		},
	});

const STATES = [
	ofSchedule(schedule({ id: "p0", name: "Dependency check" })),
	ofSchedule(
		schedule({
			id: "p1",
			name: "Look for slow queries",
			waitsFor: {
				threadId: "t2",
				title: "Look for slow queries",
				failed: true,
			},
		}),
	),
	ofSchedule(
		schedule({
			id: "p2",
			name: "Check the payment test",
			enabled: false,
			nextRunAt: null,
			pausedReason:
				"The project's folder is not where it was saved. Save the schedule again to confirm.",
		}),
	),
	ofSchedule(
		schedule({
			id: "p3",
			name: "Tidy the notes",
			enabled: false,
			nextRunAt: null,
		}),
	),
	inThread({}),
	inThread({ id: "j2", name: "Watch the error rate", pending: true }),
	inThread({
		id: "j3",
		name: "Ask for a review",
		paused: "stopped",
		next: null,
	}),
	inThread({
		id: "j4",
		name: "Remind me to merge",
		recurring: false,
		recurrence: { type: "once", at: at(-300) },
		next: null,
		lastFiredAt: at(-300),
	}),
	inThread({ id: "j5", name: "Read the log", recurrence: null, next: null }),
];

// --- Projects -------------------------------------------------------------

const access = (p: Partial<GitAccess>): GitAccess => ({
	state: "ready",
	host: "github.com",
	account: "dana",
	via: "gh",
	...p,
});

const SENT = [
	["Checkout errors are down to 3; all from one old client.", -60],
	[null, -180],
	[
		"The payment test failed twice in ten runs: the clock in the fixture is read before the mocked one is installed, so line 48 compares two different days.",
		-2000,
	],
].map(([reply, m], i) => ({
	threadId: `t${i}`,
	title: `Morning look at checkout errors ${i + 1}`,
	key: null,
	at: at(m as number),
	reply: reply as string | null,
}));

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
				<HostOnlyNote />
				<SchedulesList list={[ofSchedule(schedule({}))]} canEdit={false} />
			</div>
		),
	},
	{
		id: "schedules-states",
		title: "Schedules: every state a row can be in",
		render: () => <SchedulesList list={STATES} canEdit />,
	},
	{
		id: "schedules-many",
		title: "Schedules: 15, one long name, with search",
		render: () => (
			<SchedulesList list={MANY_SCHEDULES.map(ofSchedule)} canEdit />
		),
	},
	{
		id: "schedule-sent",
		title: "Schedule history: replies in one thread, and threads it started",
		render: () => (
			<div className="grid gap-6">
				<SentDays messages={SENT} opened={false} />
				<SentDays messages={SENT} opened />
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
];
