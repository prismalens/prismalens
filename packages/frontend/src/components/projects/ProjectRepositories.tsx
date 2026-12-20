// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectKind,
	ProjectMember,
	ProjectSettings,
} from "@prismalens/contracts";
import { FolderGit2 } from "lucide-react";
import { useState } from "react";
import { Read } from "@/components/kit/Read";
import { shortPaths } from "@/components/run-workspace/WorkspacePicker";
import { MutationError } from "@/components/shared/MutationError";
import { PathTail } from "@/components/shared/PathTail";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Empty } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	useLocateProject,
	useProjectMembers,
	useProjectScan,
	useProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import { BrowseButton } from "./AddProjectDialog";
import { MemberSettingsRows, opensSeveral } from "./ProjectSettings";

/** The Git repositories in the project's folder, looked for again while the page is open. */
export function ProjectRepositories({
	id,
	kind,
}: {
	id: string;
	kind: ProjectKind;
}) {
	const settings = useProjectSettings(id);
	const read = useRead("Repositories", settings);
	const scan = useProjectScan(
		id,
		kind !== "remote" && !!settings.data?.canEdit,
	);
	const { add, remove, update } = useProjectMembers();
	const locate = useLocateProject();
	const revision = settings.data?.revision ?? 0;
	const edit = {
		add: (path: string) => add.mutate({ id, path }),
		remove: (memberId: string) => remove.mutate({ id, memberId }),
		ignore: (memberId: string, ignored: boolean) =>
			update.mutate({ id, memberId, revision, ignored }),
		locate: (memberId: string, path: string) =>
			locate.mutate({ id, memberId, path }),
		pending:
			add.isPending || remove.isPending || update.isPending || locate.isPending,
		error: add.error ?? remove.error ?? update.error ?? locate.error,
	};
	if (kind === "remote") return null;
	return (
		<Read
			read={read}
			failed="Could not load this project's repositories."
			empty={null}
			loading={null}
		>
			{(data) => (
				<RepositoryList
					edit={data.canEdit ? edit : undefined}
					members={data.members}
					settings={data}
					partial={!!scan.data?.partial || scan.isError}
				/>
			)}
		</Read>
	);
}

interface Edit {
	add: (path: string) => void;
	remove: (memberId: string) => void;
	ignore: (memberId: string, ignored: boolean) => void;
	locate: (memberId: string, path: string) => void;
	pending: boolean;
	error: Error | null;
}

export function RepositoryList({
	members,
	settings,
	partial,
	edit,
}: {
	members: readonly ProjectMember[];
	/** What each repository's own commands fall back to. */
	settings: ProjectSettings;
	/** Absent where this device can't change them. */
	edit?: Edit;
	partial: boolean;
}) {
	const short = shortPaths(members.map((m) => m.path));
	const several = opensSeveral(members);
	return (
		<SettingGroup
			title="Repositories"
			count={members.filter((m) => !m.ignored).length || undefined}
			testId="project-repositories"
			description={
				several
					? "Repositories inside this folder are included automatically. A new thread opens the ones you opened last, or all of them the first time. In your own checkouts, the agent may ask before it opens the other folders."
					: "Repositories inside this folder are included automatically."
			}
			actions={
				edit && (
					<BrowseButton
						folderOnly
						label="Add folder"
						disabled={edit.pending}
						onPick={edit.add}
						testId="project-add-folder"
					/>
				)
			}
		>
			{members.length ? (
				<Pool>
					{[...members]
						.sort((a, b) => Number(a.ignored) - Number(b.ignored))
						.map((m) => (
							<RepositoryRow
								key={m.id}
								member={m}
								name={short.get(m.path) ?? m.path}
								settings={settings}
								several={several}
								edit={edit}
							/>
						))}
				</Pool>
			) : (
				<Empty text="No repositories found" />
			)}
			<MutationError error={edit?.error} className="mt-2" />
			{partial && (
				<p
					className="mt-2 text-meta text-text-3"
					data-testid="project-repositories-partial"
				>
					Some folders could not be read, so this list may be short.
				</p>
			)}
		</SettingGroup>
	);
}

function RepositoryRow({
	member: m,
	name,
	settings,
	several,
	edit,
}: {
	member: ProjectMember;
	name: string;
	settings: ProjectSettings;
	several: boolean;
	edit?: Edit;
}) {
	const [open, setOpen] = useState(false);
	const own = Object.keys(m.override).length;
	return (
		<Row
			lead={<FolderGit2 className="size-4 text-text-3" aria-hidden />}
			label={name}
			meta={<PathTail path={m.path} className="font-mono" />}
			stackOnPhone
			trailing={
				<>
					{m.missing && (
						<span
							className="text-meta text-warn"
							data-testid="project-repository-missing"
						>
							Folder gone
						</span>
					)}
					{m.ignored && (
						<span
							className="text-meta text-text-3"
							data-testid="project-repository-ignored"
						>
							Ignored
						</span>
					)}
					{several && !m.ignored && (
						<Button
							variant="text"
							size="sm"
							aria-expanded={open}
							aria-label={`Commands for ${name}`}
							onClick={() => setOpen(!open)}
							data-testid="project-repository-commands"
						>
							{own ? `Commands (${own} own)` : "Commands"}
						</Button>
					)}
					{edit && m.missing && (
						<BrowseButton
							folderOnly
							label="Locate"
							disabled={edit.pending}
							onPick={(path) => edit.locate(m.id, path)}
							testId="project-repository-locate"
						/>
					)}
					{edit && !m.added && !m.missing && (several || m.ignored) && (
						<Button
							variant="text"
							size="sm"
							aria-label={
								m.ignored
									? `Restore ${name} to this project`
									: `Ignore ${name} in this project`
							}
							disabled={edit.pending}
							onClick={() => edit.ignore(m.id, !m.ignored)}
							data-testid="project-repository-ignore"
						>
							{m.ignored ? "Restore" : "Ignore"}
						</Button>
					)}
					{edit && (m.added || m.missing) && (
						<Button
							variant="text"
							size="sm"
							aria-label={`Remove ${name} from this project`}
							disabled={edit.pending}
							onClick={() => edit.remove(m.id)}
							data-testid="project-repository-remove"
						>
							Remove
						</Button>
					)}
				</>
			}
			below={open && <MemberSettingsRows data={settings} member={m} />}
			testId="project-repository"
		/>
	);
}
