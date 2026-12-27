// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare, Pencil, Play, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useRef } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { modelName } from "@/components/agent/agent-choice";
import { fact } from "@/components/kit/fact";
import { ContextMenu } from "@/components/kit/Menu";
import { surfaceEntries } from "@/components/kit/registry";
import { Text } from "@/components/kit/Text";
import { FindFolder } from "@/components/projects/ProjectList";
import { Hint } from "@/components/shared/Hint";
import { Press } from "@/components/shared/Press";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAllRepositories } from "@/lib/api/hooks";
import { useHarnesses } from "@/lib/api/hooks/use-settings-orpc";
import { useRead } from "@/lib/api/read";
import { cn } from "@/lib/utils";
import { shortProject } from "./ProjectName";
import { whenText } from "./schedule-time";
import type { Scheduled } from "./scheduled";
import { ThreadPick } from "./ThreadPick";
import { useScheduleActs } from "./use-schedule-acts";

const LINK = "min-h-0! font-medium text-accent hover:underline";

export function ThreadLink({
	id,
	className,
	children,
}: {
	id: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<Link to="/threads/$id" params={{ id }} className={cn(LINK, className)}>
			{children}
		</Link>
	);
}

/** What the rule leaves out: the next time, and what the message waits for. */
function nextWords(s: Scheduled): string {
	const next = s.next ? `Next ${whenText(s.next)}` : "";
	const waits = !s.waits
		? ""
		: s.thread
			? "A message waits for the thread"
			: s.waits.failed
				? ""
				: "Waits for its last thread";
	return [next, waits].filter(Boolean).join(". ");
}

/** One schedule: what it sends, how often, is it on. Press: run it, change it, switch it. */
export function ScheduleRow({
	s,
	canEdit,
	onEdit,
	onDelete,
}: {
	s: Scheduled;
	canEdit: boolean;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const acts = useScheduleActs(s);
	const navigate = useNavigate();
	const harnesses = useRead("Agents", useHarnesses());
	// Until they are read, the id and stored model stand for their names.
	const data = harnesses.status === "ready" ? harnesses.data : undefined;
	const on = s.state === "on";
	const quiet = s.state === "off" || s.state === "sent";
	const stuck = s.state === "stuck";
	const agent = data?.harnesses.find((h) => h.id === s.agent?.harness);
	const icon = "text-text-3 touch:size-11 max-sm:size-11";
	const words = nextWords(s);
	return (
		<ContextMenu
			label={`${s.name} actions`}
			nativeOnLinks
			entries={surfaceEntries("schedule.row", "more", {
				href: `${window.location.origin}/schedules/${s.id}`,
				open: () =>
					void navigate({ to: "/schedules/$id", params: { id: s.id } }),
				runNow: acts.runNow,
				setEnabled: acts.setEnabled,
				edit: onEdit,
				remove: () =>
					acts.asksFirst ? onDelete() : void acts.remove().catch(() => {}),
				facts: {
					is: {
						enabled: on,
						editable: canEdit,
						busy: acts.busy || stuck,
						page: true,
						over: s.state === "sent",
					},
				},
			})}
		>
			<li
				className="relative grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 py-3 pl-6 after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:left-6 after:h-px after:bg-hairline first:after:hidden sm:gap-x-6"
				data-testid="schedule-row"
			>
				<Link
					to="/schedules/$id"
					params={{ id: s.id }}
					className={cn(
						"col-start-1 min-h-0! self-start text-left text-body font-medium wrap-anywhere hover:underline max-sm:pt-2.5 max-sm:pb-1.5",
						quiet ? "text-text-3" : "text-text-1",
					)}
				>
					{s.name}
				</Link>
				<div className="col-start-2 row-start-1 flex items-center self-start sm:row-span-2 sm:gap-1">
					{canEdit && (
						<>
							<Hint label="Run now">
								<Button
									variant="text"
									size="icon-sm"
									aria-label={`Run ${s.name} now`}
									disabled={stuck || acts.busy}
									onClick={acts.runNow}
									className={icon}
								>
									<Play />
								</Button>
							</Hint>
							<Hint label="Edit">
								<Button
									variant="text"
									size="icon-sm"
									aria-label={`Edit ${s.name}`}
									onClick={onEdit}
									className={icon}
								>
									<Pencil />
								</Button>
							</Hint>
						</>
					)}
					{/* One time that is over has nothing left to switch: Edit gives it a new one. */}
					{s.state === "sent" ? (
						<span className="w-[38px] max-sm:w-11" />
					) : (
						<Switch
							checked={on}
							disabled={!canEdit || stuck || acts.busy}
							onCheckedChange={acts.setEnabled}
							aria-label={`${s.name} on`}
						/>
					)}
				</div>
				<Message text={s.message} quiet={quiet} />
				<div className="col-span-2 mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-meta text-text-3 max-sm:pb-1.5">
					{/* A stuck row stands outside its project's heading, so it names it. */}
					{stuck && s.project.name && (
						<Text overflow="truncate" className="min-w-0">
							{shortProject(s.project.name)}
						</Text>
					)}
					<span className="shrink-0">
						<Hint label={words} when={on && !!words}>
							<span className={cn("tabular-nums", !quiet && "text-text-1")}>
								{s.when}
								{on && words && <span className="sr-only">. {words}</span>}
							</span>
						</Hint>
						{s.sent && (
							<>
								{", "}
								<ThreadLink id={s.sent.threadId}>
									sent {whenText(s.sent.at)}
								</ThreadLink>
							</>
						)}
					</span>
					{s.agent && (
						<span className="inline-flex min-w-0 items-center gap-1.5">
							{/* One brand sets a taller least size: it must not grow the line. */}
							<span className="-my-1 flex shrink-0">
								<AgentMark id={s.agent.harness} className="size-3.5" />
							</span>
							<span className="truncate" {...fact("model")}>
								<span className="sr-only">
									{agent?.label ?? s.agent.harness}{" "}
								</span>
								{modelName(agent, s.agent.model) ??
									agent?.label ??
									s.agent.harness}
							</span>
						</span>
					)}
					{s.thread && (
						<ThreadLink
							id={s.thread.id}
							className="flex min-w-0 items-center gap-1.5 font-normal"
						>
							<MessageSquare aria-hidden className="size-3.5 shrink-0" />
							<span className="truncate">{s.thread.title}</span>
						</ThreadLink>
					)}
				</div>
				<ScheduleNote s={s} canEdit={canEdit} onEdit={onEdit} />
			</li>
		</ContextMenu>
	);
}

/** What the schedule itself has to say, with its fix; nothing while it simply runs. */
export function ScheduleNote({
	s,
	canEdit,
	onEdit,
}: {
	s: Scheduled;
	canEdit: boolean;
	onEdit: () => void;
}) {
	const acts = useScheduleActs(s);
	if (s.state === "stuck")
		return (
			<Line mark={<TriangleAlert aria-hidden className="text-warn" />}>
				{s.fault ? "Can't send: " : "Can't send. "}
				{s.stuck}{" "}
				{canEdit &&
					(s.fault === "folder_missing" && s.project.id ? (
						<FindFolder
							id={s.project.id}
							name={shortProject(s.project.name ?? "")}
						/>
					) : s.fault === "thread_gone" && !s.past ? (
						<PickThread s={s} />
					) : (
						<Press type="button" className={LINK} onClick={onEdit}>
							Edit
						</Press>
					))}
			</Line>
		);
	if (s.state === "held")
		return (
			<Line>
				Off since you stopped the thread.{" "}
				{canEdit && (
					<Press
						type="button"
						className={LINK}
						disabled={acts.busy}
						onClick={() => acts.setEnabled(true)}
					>
						Resume
					</Press>
				)}
			</Line>
		);
	if (s.state === "on" && s.waits?.failed)
		return (
			<Line>
				Waits: its last thread failed.{" "}
				<ThreadLink id={s.waits.threadId}>{s.waits.title}</ThreadLink>
			</Line>
		);
	return null;
}

/** Puts a schedule whose thread was deleted on the one picked. */
function PickThread({ s }: { s: Scheduled }) {
	const acts = useScheduleActs(s);
	const projects = useAllRepositories();
	const icons = new Map(projects.data?.data.map((p) => [p.id, p.iconUrl]));
	return (
		<span className="inline-flex max-w-full align-middle">
			<ThreadPick
				value={null}
				onPick={(t) => acts.move(t.id)}
				faultId={`schedule-pick-${s.id}`}
				icons={icons}
			/>
		</span>
	);
}

function Line({ mark, children }: { mark?: ReactNode; children: ReactNode }) {
	return (
		<p className="col-span-2 m-0 mt-1 flex items-start gap-1.5 text-meta text-text-1 max-sm:pb-1.5 [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
			{mark}
			<span className="min-w-0 wrap-anywhere">{children}</span>
		</p>
	);
}

/** The message's first lines; cut, its hint says it all, and a touch screen wraps it. */
function Message({ text, quiet }: { text: string; quiet: boolean }) {
	const el = useRef<HTMLParagraphElement>(null);
	return (
		<Hint
			label={text}
			skip={() =>
				!el.current || el.current.scrollHeight <= el.current.clientHeight
			}
		>
			<p
				ref={el}
				data-full-text=""
				className={cn(
					"col-span-2 m-0 line-clamp-1 text-pretty text-body pointer-coarse:line-clamp-none max-sm:-mt-1.5 sm:col-span-1 sm:col-start-1 sm:line-clamp-2",
					quiet ? "text-text-3" : "text-text-2",
				)}
			>
				{text}
			</p>
		</Hint>
	);
}
