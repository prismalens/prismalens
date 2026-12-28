// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronRight, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { HostOnlyNote } from "@/components/schedules/HostOnlyNote";
import { ScheduleForm } from "@/components/schedules/ScheduleForm";
import { ScheduleTemplates } from "@/components/schedules/schedule-templates";
import { PageActions } from "@/components/settings/PageTop";
import { Press } from "@/components/shared/Press";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { HelperThread } from "@/components/thread/HelperThread";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useAllRepositories } from "@/lib/api/hooks";
import { useSchedules } from "@/lib/api/hooks/use-schedules-orpc";
import { useRead } from "@/lib/api/read";
import { getErrorMessage } from "@/lib/get-error-message";
import { cn } from "@/lib/utils";
import { ProjectName } from "./ProjectName";
import { ScheduleDialogs } from "./ScheduleDialogs";
import { ScheduleRow } from "./ScheduleRow";
import {
	byProject,
	found,
	inOrder,
	ofSchedule,
	ofThreadSchedule,
	type Scheduled,
} from "./scheduled";

/** New schedule for the host, View only elsewhere (#979, #1020). */
export function NewScheduleAction() {
	const { data } = useSchedules();
	const [creating, setCreating] = useState(false);
	if (!data) return null;
	if (!data.canEdit)
		return (
			<span className="inline-flex items-center gap-1.5 text-meta text-text-3">
				<Lock className="size-3.5" />
				<span className="max-sm:sr-only">View only</span>
			</span>
		);
	return (
		<>
			<Button onClick={() => setCreating(true)} data-testid="new-schedule">
				<Plus />
				<span className="max-sm:sr-only">New schedule</span>
			</Button>
			<ScheduleForm open={creating} onOpenChange={setCreating} />
		</>
	);
}

/** From this many schedules on, the page has a search. */
const SEARCH_FROM = 10;

/** Every device sees the same schedules: those that start a thread each time, and every thread's own (#979). */
export function SchedulesSection() {
	const { data, isLoading, error, refetch } = useSchedules();
	if (isLoading) return <Loading />;
	if (error)
		return (
			<Problem text={getErrorMessage(error)} onRetry={() => void refetch()} />
		);
	if (!data) return null;
	const { canEdit } = data;
	const list = [
		...data.schedules.map(ofSchedule),
		...data.inThreads.map(ofThreadSchedule),
	];
	return (
		<div className="grid w-full grid-cols-[minmax(0,1fr)] gap-5">
			{!canEdit && <HostOnlyNote />}
			{list.length === 0 ? (
				<>
					<Empty testId="schedules-empty" text="No schedules yet" />
					<ScheduleTemplates />
					{/* The host starts from a template; the ask-how box is for those who can't. */}
					{!canEdit && <HelperThread place="schedules" />}
				</>
			) : (
				<SchedulesList list={list} canEdit={canEdit} />
			)}
		</div>
	);
}

/** What can't send leads the page, outside its project, so a folded project never hides it. */
export function SchedulesList({
	list,
	canEdit,
}: {
	list: Scheduled[];
	canEdit: boolean;
}) {
	const projects = useRead("Projects", useAllRepositories());
	// A project with no icon read yet shows its letter.
	const icons = new Map(
		projects.status === "ready"
			? projects.data.data.map((p) => [p.id, p.iconUrl] as const)
			: [],
	);
	const [query, setQuery] = useState("");
	const [shut, setShut] = useState<readonly string[]>([]);
	const [all, setAll] = useState(false);
	const [asked, setAsked] = useState<{
		id: string;
		act: "edit" | "delete";
	} | null>(null);
	const subject = asked && list.find((s) => s.id === asked.id);
	const typed = query.trim();
	const matching = inOrder(typed ? list.filter((s) => found(s, typed)) : list);
	const over = matching.filter((s) => s.state === "sent");
	const stuck = matching.filter((s) => s.state === "stuck");
	const groups = byProject(
		matching.filter(
			(s) => s.state !== "stuck" && (all || typed || s.state !== "sent"),
		),
	);
	const wide = useMediaQuery("(min-width: 768px)");
	const search = (
		<Input
			type="search"
			aria-label="Search schedules"
			placeholder="Name, project or thread"
			value={query}
			onChange={(e) => setQuery(e.target.value)}
			className="max-md:h-11 md:order-first md:w-56"
		/>
	);
	const rows = (label: string, of: Scheduled[]) => (
		<ul aria-label={label} className="m-0 list-none p-0">
			{of.map((s) => (
				<ScheduleRow
					key={s.id}
					s={s}
					canEdit={canEdit}
					onEdit={() => setAsked({ id: s.id, act: "edit" })}
					onDelete={() => setAsked({ id: s.id, act: "delete" })}
				/>
			))}
		</ul>
	);
	return (
		<div className="grid gap-7" data-testid="schedule-list">
			{list.length >= SEARCH_FROM &&
				(wide ? <PageActions>{search}</PageActions> : search)}
			{typed && matching.length === 0 && (
				<Empty testId="schedules-none-found" text="No schedule matches" />
			)}
			{stuck.length > 0 && rows("Can't send", stuck)}
			{groups.map(({ key, name, rows: of }) => {
				const open = !!typed || !shut.includes(key);
				return (
					<section key={key} aria-label={name ?? "No project"}>
						<h2 className="relative m-0 text-body font-semibold after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-hairline">
							<Press
								type="button"
								aria-expanded={open}
								disabled={!!typed}
								onClick={() =>
									setShut((now) =>
										open ? [...now, key] : now.filter((k) => k !== key),
									)
								}
								className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-control text-left hover:bg-row-hover max-sm:min-h-11 touch:min-h-11"
							>
								<ProjectName
									name={name}
									iconUrl={icons.get(key)}
									className="gap-2"
								/>
								<ChevronRight
									aria-hidden
									className={cn(
										"size-3.5 shrink-0 text-text-3",
										open && "rotate-90",
										typed && "invisible",
									)}
								/>
							</Press>
						</h2>
						{open && rows(name ?? "No project", of)}
					</section>
				);
			})}
			{over.length > 0 && !all && !typed && (
				<Button
					variant="text"
					className="-mt-4 -ml-2.5 justify-self-start max-sm:h-11"
					onClick={() => setAll(true)}
				>
					Show finished
				</Button>
			)}
			{subject && (
				<ScheduleDialogs
					s={subject}
					act={asked.act}
					onClose={() => setAsked(null)}
				/>
			)}
		</div>
	);
}
