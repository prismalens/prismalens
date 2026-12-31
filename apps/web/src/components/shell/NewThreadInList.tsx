// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository } from "@prismalens/wire";
import { Plus } from "lucide-react";
import { type PickerOption, pickerList } from "@/components/kit/Picker";
import { NoProjectSign } from "@/components/kit/signs";
import { ProjectsProblem } from "@/components/projects/ProjectsProblem";
import { Loading } from "@/components/shared/State";
import { ProjectMarkPart } from "@/components/shell/RowLines";
import { useThreadListModel } from "@/components/shell/ThreadList";
import { useCurrentThread } from "@/hooks/use-current-thread";
import type { RepositoriesFailure } from "@/lib/api/hooks/use-repositories-orpc";
import { useHostImages } from "@/lib/api/hooks/use-sources-orpc";
import { lastSubject, subjectMenu } from "@/lib/last-subject";

/** The projects a new thread can start in, then No project and Add project. */
export function NewThreadInList({
	label,
	projects,
	failure,
	onPick,
	onAdd,
}: {
	label: string;
	/** Missing when they did not load; `failure` says so. */
	projects:
		| Pick<Repository, "id" | "fullName" | "iconUrl" | "sign">[]
		| undefined;
	failure: RepositoriesFailure | null;
	onPick: (project: string | null) => void;
	onAdd: () => void;
}) {
	const List = pickerList.useLoaded(true)?.PickerList;
	const { model } = useThreadListModel();
	const current = useCurrentThread();
	const images = useHostImages();
	const here = [
		...model.needs,
		...model.pinned,
		...model.active,
		...model.settled,
	].find((n) => n.id === current)?.thread.repositoryId;
	if (!List) return <Loading rows={3} />;
	const named = (projects ?? []).map((p) => ({
		id: p.id,
		name: p.fullName,
		iconUrl: p.iconUrl,
		sign: p.sign,
	}));
	const menu = subjectMenu(named, here ? `project:${here}` : lastSubject());
	const first = named.filter((p) => !menu.projects.includes(p));
	return (
		<>
			<ProjectsProblem failure={failure} />
			<List
				label={label}
				search
				searchPlaceholder={`${label}…`}
				emptyText="No match"
				listTestId="new-in"
				values={[]}
				options={[
					...[...first, ...menu.projects].map(
						(p): PickerOption => ({
							id: p.id,
							name: p.name,
							mark: (
								<ProjectMarkPart
									name={p.name}
									iconUrl={p.iconUrl}
									sign={p.sign}
									images={images}
									size="row"
								/>
							),
							testId: `new-in-${p.id}`,
						}),
					),
					{
						id: "none",
						name: "No project",
						icon: NoProjectSign,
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

/** The list with the picker's code it draws with, so either failing to load can be said and tried again. */
export const loadNewThreadInList = () =>
	pickerList.load().then(() => NewThreadInList);
