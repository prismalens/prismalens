// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare, Pencil, Play, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { AgentMark } from "@/components/agent/AgentMark";
import { modelName } from "@/components/agent/agent-choice";
import { ContextMenu } from "@/components/kit/Menu";
import { surfaceEntries } from "@/components/kit/registry";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useHarnesses } from "@/lib/api/hooks/use-settings-orpc";
import { cn } from "@/lib/utils";
import { whenText } from "./schedule-time";
import type { Scheduled } from "./scheduled";
import { useScheduleActs } from "./use-schedule-acts";

const LINK = "min-h-0! font-medium text-accent hover:underline";

function ThreadLink({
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
	const { data } = useHarnesses();
	const on = s.state === "on";
	const quiet = s.state === "off" || s.state === "sent";
	const stuck = s.state === "stuck";
	const page = s.of.kind === "new" ? s.of.schedule.id : null;
	const agent = data?.harnesses.find((h) => h.id === s.agent?.harness);
	const open = () =>
		void (page
			? navigate({ to: "/schedules/$id", params: { id: page } })
			: s.thread &&
				navigate({
					to: "/threads/$id",
					params: { id: s.thread.id },
				}));
	const icon = "text-text-3 touch:size-11 max-sm:size-11";
	const name = cn(
		"col-start-1 min-h-0! self-start text-left text-body font-medium wrap-anywhere hover:underline max-sm:pt-2.5 max-sm:pb-1.5",
		quiet ? "text-text-3" : "text-text-1",
	);
	const words = nextWords(s);
	return (
		<ContextMenu
			label={`${s.name} actions`}
			nativeOnLinks
			entries={surfaceEntries("schedule.row", "more", {
				href: `${window.location.origin}${page ? `/schedules/${page}` : `/threads/${s.thread?.id}`}`,
				open,
				runNow: acts.runNow,
				setEnabled: acts.setEnabled,
				edit: onEdit,
				remove: onDelete,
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
				{page ? (
					<Link to="/schedules/$id" params={{ id: page }} className={name}>
						{s.name}
					</Link>
				) : canEdit ? (
					<button type="button" onClick={onEdit} className={name}>
						{s.name}
					</button>
				) : (
					<span className={cn(name, "hover:no-underline")}>{s.name}</span>
				)}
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
				<p
					className={cn(
						"col-span-2 m-0 line-clamp-1 text-pretty text-body max-sm:-mt-1.5 sm:col-span-1 sm:col-start-1 sm:line-clamp-2",
						quiet ? "text-text-3" : "text-text-2",
					)}
				>
					{s.message}
				</p>
				<div className="col-span-2 mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-meta text-text-3 max-sm:pb-1.5">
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
							<AgentMark id={s.agent.harness} className="-my-1 size-3.5" />
							<span className="truncate">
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
				{stuck && (
					<Line mark={<TriangleAlert aria-hidden className="text-warn" />}>
						Can't send. {s.stuck}{" "}
						{canEdit && (
							<button type="button" className={LINK} onClick={onEdit}>
								Edit
							</button>
						)}
					</Line>
				)}
				{s.state === "held" && (
					<Line>
						Off since you stopped the thread.{" "}
						{canEdit && (
							<button
								type="button"
								className={LINK}
								disabled={acts.busy}
								onClick={() => acts.setEnabled(true)}
							>
								Resume
							</button>
						)}
					</Line>
				)}
				{on && s.waits?.failed && (
					<Line>
						Waits: its last thread failed.{" "}
						<ThreadLink id={s.waits.threadId}>{s.waits.title}</ThreadLink>
					</Line>
				)}
			</li>
		</ContextMenu>
	);
}

/** What the row itself has to say, with its fix. */
function Line({ mark, children }: { mark?: ReactNode; children: ReactNode }) {
	return (
		<p className="col-span-2 m-0 mt-1 flex items-start gap-1.5 text-meta text-text-1 max-sm:pb-1.5 [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
			{mark}
			<span className="min-w-0 wrap-anywhere">{children}</span>
		</p>
	);
}
