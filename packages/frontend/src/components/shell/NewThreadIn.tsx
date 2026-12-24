// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useNavigate } from "@tanstack/react-router";
import { MessageSquare, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type PickerOption, pickerList } from "@/components/kit/Picker";
import { KitPopover } from "@/components/kit/Popover";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import { ProjectMarkView } from "@/components/shared/ProjectMarkView";
import { Loading } from "@/components/shared/State";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { useCurrentThread } from "@/hooks/use-current-thread";
import {
	type RepositoriesFailure,
	useAllRepositories,
} from "@/lib/api/hooks/use-repositories-orpc";
import { lastSubject, subjectMenu } from "@/lib/last-subject";
import { useAfterFirstContent } from "@/lib/lazy";

const LABEL = "New thread in";

/** New thread asks where first: the open thread's project is on top, so Enter takes it. */
export function NewThreadIn({
	trigger,
	hint,
	keys,
}: {
	trigger: ReactNode;
	hint?: string;
	keys?: string[];
}) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const repos = useAllRepositories({
		enabled: useAfterFirstContent(),
	});
	const go = (search: { project?: string; none?: boolean }) => {
		setOpen(false);
		void navigate({ to: "/new", search });
	};
	return (
		<KitPopover
			trigger={trigger}
			family="picker"
			label={LABEL}
			{...(hint
				? { hint, hintProps: { side: "right" as const, ...(keys && { keys }) } }
				: {})}
			open={open}
			// With no project to choose there is nothing to ask.
			onOpenChange={(o) =>
				o && repos.data?.data.length === 0 ? go({}) : setOpen(o)
			}
			dismiss="tab-out"
			contentProps={{
				// The list takes focus itself (its search); Radix would pull it to the content.
				onOpenAutoFocus: (e) => e.preventDefault(),
			}}
		>
			{open && !repos.settled && <Loading rows={3} />}
			{open && repos.settled && (
				<Projects
					projects={repos.data?.data}
					failure={repos.failure}
					onPick={(id) => go(id ? { project: id } : { none: true })}
					onAdd={() => {
						setOpen(false);
						void navigate({
							to: "/settings",
							search: { tab: "projects", add: true },
						});
					}}
				/>
			)}
		</KitPopover>
	);
}

function Projects({
	projects,
	failure,
	onPick,
	onAdd,
}: {
	/** Missing when they did not load; `failure` says so. */
	projects: { id: string; fullName: string }[] | undefined;
	failure: RepositoriesFailure | null;
	onPick: (project: string | null) => void;
	onAdd: () => void;
}) {
	const List = pickerList.useLoaded(true)?.PickerList;
	const { model } = useThreadListModel();
	const current = useCurrentThread();
	const here = [...model.pinned, ...model.active, ...model.settled].find(
		(n) => n.id === current,
	)?.thread.repositoryId;
	if (!List) return <Loading rows={3} />;
	const named = (projects ?? []).map((p) => ({ id: p.id, name: p.fullName }));
	const menu = subjectMenu(named, here ? `project:${here}` : lastSubject());
	const first = named.filter((p) => !menu.projects.includes(p));
	return (
		<>
			<ProjectsProblem failure={failure} />
			<List
				label={LABEL}
				search
				searchPlaceholder={`${LABEL}…`}
				emptyText="No match"
				listTestId="new-in"
				values={[]}
				options={[
					...[...first, ...menu.projects].map(
						(p): PickerOption => ({
							id: p.id,
							name: p.name,
							mark: (
								<ProjectMarkView
									name={p.name}
									iconUrl={null}
									images={false}
									size="xs"
								/>
							),
							testId: `new-in-${p.id}`,
						}),
					),
					{
						id: "none",
						name: "No project",
						icon: MessageSquare,
						testId: "new-in-none",
					},
				]}
				actions={[
					{ id: "add", name: "Add project", icon: Plus, testId: "new-in-add" },
				]}
				pick={(o) =>
					o.id === "add" ? onAdd() : onPick(o.id === "none" ? null : o.id)
				}
			/>
		</>
	);
}
