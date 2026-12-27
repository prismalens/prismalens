// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_LEVEL_LABEL } from "@prismalens/wire";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, Lock, Pencil, Play } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { modelName } from "@/components/agent/agent-choice";
import { fact } from "@/components/kit/fact";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { BackMark, PageTop } from "@/components/settings/PageTop";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAllRepositories } from "@/lib/api/hooks";
import { useHarnesses } from "@/lib/api/hooks/use-settings-orpc";
import { useRead } from "@/lib/api/read";
import { scheduleWhen } from "@/lib/format-time";
import { HostOnlyNote } from "./HostOnlyNote";
import { ProjectName } from "./ProjectName";
import { ScheduleDialogs } from "./ScheduleDialogs";
import { ScheduleNote, ThreadLink } from "./ScheduleRow";
import { SentHistory } from "./SentHistory";
import { whenText } from "./schedule-time";
import type { Scheduled } from "./scheduled";
import { useScheduleActs } from "./use-schedule-acts";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One schedule of either kind: what it sends, where and when, and the messages it sent. */
export function SchedulePage({
	s,
	canEdit,
	onAsking,
}: {
	s: Scheduled;
	canEdit: boolean;
	/** One of its dialogs opened or closed. */
	onAsking: (asking: boolean) => void;
}) {
	const navigate = useNavigate();
	const acts = useScheduleActs(s);
	const [asked, setAct] = useState<"edit" | "duplicate" | "delete" | null>(
		null,
	);
	const setAsked = (act: typeof asked) => {
		setAct(act);
		onAsking(act !== null);
	};
	const stuck = s.state === "stuck";
	const on = s.state === "on";
	const ctx = {
		href: `${window.location.origin}/schedules/${s.id}`,
		open: () => {},
		runNow: acts.runNow,
		setEnabled: acts.setEnabled,
		edit: () => setAsked("edit"),
		duplicate: () => setAsked("duplicate"),
		remove: () => {
			if (acts.asksFirst) return setAsked("delete");
			// The list drops it before the page is left; hold what the page shows until then.
			onAsking(true);
			acts.remove().then(
				() => navigate({ to: "/schedules" }),
				() => onAsking(false),
			);
		},
		facts: {
			is: {
				enabled: on,
				editable: canEdit,
				busy: acts.busy || stuck,
				page: true,
				over: s.state === "sent",
				inThread: s.of.kind === "thread",
			},
		},
	};
	/** On the title's line; a phone has them on a line of their own. */
	const controls = (phone: boolean) => {
		const size = phone ? "h-11 flex-1" : "max-sm:hidden";
		return (
			<>
				<Button
					variant="secondary"
					className={size}
					disabled={stuck || acts.busy}
					onClick={acts.runNow}
				>
					<Play />
					Run now
				</Button>
				<Button variant="secondary" className={size} onClick={ctx.edit}>
					<Pencil />
					Edit
				</Button>
				{s.state !== "sent" && (
					<span className={phone ? "flex" : "flex max-sm:hidden"}>
						<Switch
							checked={on}
							disabled={stuck || acts.busy}
							onCheckedChange={acts.setEnabled}
							aria-label={`${s.name} on`}
						/>
					</span>
				)}
			</>
		);
	};
	return (
		<>
			<Surface id="schedule.header" ctx={ctx}>
				<PageTop
					title={s.name}
					back={
						<Link to="/schedules">
							<BackMark />
						</Link>
					}
					mark={
						<Button
							variant="text"
							size="icon"
							aria-label="Back to Schedules"
							className="-ml-2 max-md:hidden"
							asChild
						>
							<Link to="/schedules">
								<ChevronLeft />
							</Link>
						</Button>
					}
				>
					{canEdit ? (
						controls(false)
					) : (
						<span className="inline-flex items-center gap-1.5 text-meta text-text-3">
							<Lock className="size-3.5" />
							<span className="max-sm:sr-only">View only</span>
						</span>
					)}
					<SurfaceMore id="schedule.header" ctx={ctx} align="end" />
				</PageTop>
			</Surface>
			<div className="grid gap-8">
				<div className="grid gap-5">
					{!canEdit && <HostOnlyNote />}
					{canEdit && (
						<div className="flex items-center gap-2 sm:hidden">
							{controls(true)}
						</div>
					)}
					<ScheduleNote s={s} canEdit={canEdit} onEdit={ctx.edit} />
					<Facts s={s} />
				</div>
				{/* A deleted thread's messages went with it. */}
				{(s.of.kind === "new" || s.thread) && (
					<SettingGroup title="History" className="mt-0!">
						<SentHistory id={s.id} threadId={s.thread?.id ?? null} />
					</SettingGroup>
				)}
			</div>
			{asked && (
				<ScheduleDialogs
					s={s}
					act={asked}
					onClose={() => setAsked(null)}
					onDeleted={() => navigate({ to: "/schedules" })}
					onMoved={(id) =>
						void navigate({
							to: "/schedules/$id",
							params: { id },
							replace: true,
						})
					}
				/>
			)}
		</>
	);
}

function Facts({ s }: { s: Scheduled }) {
	const harnesses = useRead("Agents", useHarnesses());
	// Until they are read, the id and stored model stand for their names.
	const data = harnesses.status === "ready" ? harnesses.data : undefined;
	const projects = useAllRepositories();
	const agent = data?.harnesses.find((h) => h.id === s.agent?.harness);
	const icon = projects.data?.data.find((p) => p.id === s.project.id)?.iconUrl;
	const times =
		s.of.kind === "new"
			? s.of.schedule
			: {
					description: s.of.schedule.description ?? "",
					recurrence: s.of.schedule.job.recurrence,
				};
	const once = times.recurrence?.type === "once";
	return (
		<dl className="m-0 grid gap-4" data-testid="schedule-facts">
			<Fact term="Message">
				<p className="m-0 whitespace-pre-wrap wrap-anywhere">{s.message}</p>
			</Fact>
			<Fact term="Project">
				<ProjectName name={s.project.name} iconUrl={icon} />
			</Fact>
			{s.thread && (
				<Fact term="Thread">
					<ThreadLink id={s.thread.id} className="font-normal">
						{s.thread.title}
					</ThreadLink>
				</Fact>
			)}
			{s.agent && (
				<Fact term="Runs with">
					<span className="flex items-start gap-1.5" {...fact("model")}>
						<span className="mt-0.75 flex shrink-0">
							<AgentMark id={s.agent.harness} className="size-3.5" />
						</span>
						{[
							agent?.label ?? s.agent.harness,
							modelName(agent, s.agent.model),
							s.agent.effort && `${s.agent.effort} effort`,
							s.agent.access
								? `${ACCESS_LEVEL_LABEL[s.agent.access]} access`
								: "Your default access",
						]
							.filter(Boolean)
							.join(", ")}
					</span>
				</Fact>
			)}
			{!once && times.recurrence && (
				<Fact term="Repeats">
					{scheduleWhen({
						description: times.description,
						recurrence: times.recurrence,
					})}
				</Fact>
			)}
			{s.next && (
				<Fact term={once ? "Once" : "Next"}>{capital(whenText(s.next))}</Fact>
			)}
			{s.sent && (
				<Fact term="Once">
					<ThreadLink id={s.sent.threadId} className="font-normal">
						sent {whenText(s.sent.at)}
					</ThreadLink>
				</Fact>
			)}
		</dl>
	);
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
	return (
		<div className="grid gap-x-4 sm:grid-cols-[6.5rem_minmax(0,1fr)]">
			<dt className="text-meta leading-5 text-text-3">{term}</dt>
			<dd className="m-0 min-w-0 text-body text-text-1">{children}</dd>
		</div>
	);
}
