// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	AUTO_START_ACCESS_LEVEL,
	type Schedule,
	type ScheduleTick,
	type ThreadStatusInfo,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import {
	ChevronLeft,
	Lock,
	Moon,
	Pencil,
	Play,
	TriangleAlert,
} from "lucide-react";
import type { ReactNode } from "react";
import type { SurfaceCtx } from "@/components/kit/actions";
import { Status } from "@/components/kit/Status";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { spanText } from "@/components/schedules/schedule-form";
import {
	clock,
	durationText,
	whenText,
} from "@/components/schedules/schedule-time";
import {
	aboutText,
	latestNote,
	threadWord,
	tickLine,
} from "@/components/schedules/tick-copy";
import { Button } from "@/components/ui/button";
import { scheduleWhen } from "@/lib/format-time";
import { stopRowWords } from "@/lib/provider-stop";
import { threadLink } from "@/lib/thread-rows";
import { infoReason, isAskStatus } from "@/lib/thread-status";
import { cn } from "@/lib/utils";

export function Note({
	tone,
	icon,
	children,
}: {
	tone: "bad" | "warn";
	icon: React.ReactNode;
	children: React.ReactNode;
}) {
	return (
		<div
			role="status"
			className="flex items-start gap-2.5 rounded-pool bg-surface-2 px-3.5 py-3 text-body text-text-1"
		>
			<span
				className={cn(
					"mt-0.5 shrink-0 [&_svg]:size-4",
					tone === "bad" ? "text-danger" : "text-warn",
				)}
			>
				{icon}
			</span>
			<div className="min-w-0">{children}</div>
		</div>
	);
}

/** The newest slot gets a sentence when it failed or ran late (#979 mockups). */
export function LatestNote({
	tick,
	schedule,
	canEdit,
	onRun,
}: {
	tick: ScheduleTick;
	schedule: Schedule;
	canEdit: boolean;
	onRun: () => void;
}) {
	const note = latestNote(tick);
	if (note === "failed" && tick.run)
		return (
			<Note tone="bad" icon={<TriangleAlert />}>
				<strong>The last run failed.</strong>{" "}
				{tick.run.error ?? "The run stopped."}{" "}
				{schedule.enabled && schedule.nextRunAt
					? `The next run is still due ${whenText(schedule.nextRunAt)}.`
					: ""}
				<div className="mt-2 flex flex-wrap gap-2">
					<Button variant="secondary" asChild>
						<Link {...threadLink(tick.run)}>Open the run</Link>
					</Button>
					{canEdit && (
						<Button variant="ghost" onClick={onRun}>
							<Play />
							Run now
						</Button>
					)}
				</div>
			</Note>
		);
	if (note === "asleep")
		return (
			<Note tone="warn" icon={<Moon />}>
				This computer was asleep at {clock(tick.scheduledFor)}. PrismaLens ran
				the check once when it woke, at {clock(tick.decidedAt)}.
			</Note>
		);
	return null;
}

export function Facts({ schedule: s }: { schedule: Schedule }) {
	const items: Array<[string, string, string]> = [
		["Runs", aboutText(s), s.runbook ? `Runbook ${s.runbook}` : ""],
		[
			"When",
			scheduleWhen(s),
			s.enabled ? `Next ${whenText(s.nextRunAt)}` : "Paused",
		],
		[
			"Agent",
			[
				(s.harness && HARNESS_REGISTRY[s.harness as HarnessId]?.label) ??
					s.harness,
				s.model,
			]
				.filter(Boolean)
				.join(", "),
			`${ACCESS_LEVEL_LABEL[s.accessLevel ?? AUTO_START_ACCESS_LEVEL]} access`,
		],
		[
			"If missed",
			s.missedPolicy === "run_once" ? "Run once when back" : "Skip it",
			s.missedPolicy === "run_once"
				? `Within ${spanText(s.catchUpMinutes)}`
				: "",
		],
	];
	return (
		<dl className="grid grid-cols-1 gap-0.5 overflow-hidden rounded-pool bg-surface-2 @lg:grid-cols-2 @3xl:grid-cols-4">
			{items.map(([k, v, sub]) => (
				<div key={k} className="px-3.5 py-3">
					<dt className="text-meta text-text-3">{k}</dt>
					<dd className="text-heading">{v}</dd>
					{sub && <dd className="text-meta text-text-3">{sub}</dd>}
				</div>
			))}
		</dl>
	);
}

/** One run as a quiet row; a Limited or Blocked run says so with its cause, never "Failed" (#1101). */
export function TickRow({
	tick,
	info,
}: {
	tick: ScheduleTick;
	info?: ThreadStatusInfo;
}) {
	const base = tickLine(tick, clock);
	const stop = info && (info.status === "limited" || info.status === "blocked");
	// A limited run says when it resumes, from its own limit (#1101 cat 17).
	const limit = tick.run?.limit;
	const why =
		stop && info.status === "limited" && limit?.resetsAt
			? stopRowWords({ mode: info.mode, resetsAt: limit.resetsAt }, clock)
					.detail
			: stop
				? infoReason(info, Date.now())
				: null;
	// A row that shows its thread's own status says a thread's word, not a run's.
	const fromThread = !!info && (stop || isAskStatus(info.status));
	const line = fromThread
		? {
				...base,
				status: info.status,
				text: threadWord(info.status, why),
			}
		: base;
	const unseen = tick.run?.unseen === true;
	return (
		<div
			className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-1 py-1.5 @3xl:grid-cols-[150px_minmax(0,1fr)_80px_auto]"
			data-testid="schedule-tick"
			data-unseen={unseen}
		>
			<span
				className={cn(
					"flex items-center gap-1.5 text-meta",
					unseen ? "font-medium text-text-1" : "text-text-3",
				)}
			>
				{whenText(tick.scheduledFor)}
				{unseen && <span className="sr-only">, unread</span>}
			</span>
			<span className="col-start-1 flex min-w-0 text-body @3xl:col-start-auto">
				<Status
					kind={line.status}
					word={line.text}
					vocab={fromThread ? "thread" : "run"}
					className="min-w-0"
				/>
			</span>
			<span className="hidden text-meta text-text-3 @3xl:block">
				{durationText(
					tick.run?.startedAt ?? null,
					tick.run?.completedAt ?? null,
				)}
			</span>
			<span className="col-start-2 row-span-2 row-start-1 @3xl:col-start-auto @3xl:row-span-1 @3xl:row-start-auto">
				{line.link && (
					<Link
						to="/threads/$id"
						params={{ id: line.link.id }}
						className="inline-flex min-h-8 items-center text-meta text-text-2 hover:text-text-1 max-sm:min-h-11"
					>
						{line.link.label}
					</Link>
				)}
			</span>
		</div>
	);
}

/** A schedule page's title row: Run now and Edit for whoever may edit, ⋯ and right-click list the rest. */
export function ScheduleHeader({
	name,
	ctx,
	canEdit,
	running,
	end,
}: {
	name: string;
	ctx: SurfaceCtx<"schedule.header">;
	canEdit: boolean;
	running: boolean;
	end?: ReactNode;
}) {
	return (
		<Surface id="schedule.header" ctx={ctx}>
			<header
				data-title-row
				className="flex min-h-(--header-h) shrink-0 items-center gap-2 bg-surface-1 py-1.5 pr-3 pl-2"
			>
				<Button
					variant="ghost"
					size="icon-lg"
					aria-label="Back to Schedules"
					asChild
				>
					<Link to="/schedules">
						<ChevronLeft />
					</Link>
				</Button>
				<h1 className="min-w-0 flex-1 truncate text-title">{name}</h1>
				{canEdit ? (
					<>
						<Button variant="secondary" onClick={ctx.runNow} disabled={running}>
							<Play />
							<span className="max-sm:sr-only">Run now</span>
						</Button>
						<Button variant="secondary" onClick={ctx.edit}>
							<Pencil />
							<span className="max-sm:sr-only">Edit</span>
						</Button>
						<SurfaceMore id="schedule.header" ctx={ctx} align="end" />
					</>
				) : (
					<span className="inline-flex items-center gap-1.5 text-meta text-text-3">
						<Lock className="size-3.5" />
						<span className="max-sm:sr-only">View only</span>
					</span>
				)}
				{end}
			</header>
		</Surface>
	);
}
