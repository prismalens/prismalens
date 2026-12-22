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
import { Text } from "@/components/kit/Text";
import { shortPaths } from "@/components/run-workspace/WorkspacePicker";
import { MutationError } from "@/components/shared/MutationError";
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
import { getErrorMessage } from "@/lib/get-error-message";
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
	// Each action clears the others' messages, so what shows is about the last one.
	const only = () => {
		for (const m of [add, remove, update, locate]) m.reset();
	};
	const edit: Edit = {
		add: (path) => {
			only();
			return add.mutateAsync({ id, path });
		},
		remove: (memberId) => {
			only();
			remove.mutate({ id, memberId, revision });
		},
		ignore: (memberId, ignored) => {
			only();
			update.mutate({ id, memberId, revision, ignored });
		},
		locate: (memberId, path) => {
			only();
			return locate.mutateAsync({ id, memberId, path });
		},
		pending:
			add.isPending || remove.isPending || update.isPending || locate.isPending,
		addError: add.error ? getErrorMessage(add.error) : null,
		locateError: (memberId) =>
			locate.error && locate.variables?.memberId === memberId
				? getErrorMessage(locate.error)
				: null,
		error: remove.error ?? update.error,
	};
	if (kind === "remote") return null;
	return (
		<Read
			read={read}
			failed="Could not load this project's repositories."
			empty={null}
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
	/** Its promise keeps the folder dialog open, with the refusal shown there; so does `locate`'s. */
	add: (path: string) => Promise<unknown>;
	remove: (memberId: string) => void;
	ignore: (memberId: string, ignored: boolean) => void;
	locate: (memberId: string, path: string) => Promise<unknown>;
	pending: boolean;
	addError: string | null;
	locateError: (memberId: string) => string | null;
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
	// Ignored ones stand last as the page opened: a row never moves from under the pointer.
	const [last] = useState(
		() => new Set(members.filter((m) => m.ignored).map((m) => m.id)),
	);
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
						pending={edit.pending}
						error={edit.addError}
						onPick={edit.add}
						testId="project-add-folder"
					/>
				)
			}
		>
			{members.length ? (
				<Pool>
					{[...members]
						.sort((a, b) => Number(last.has(a.id)) - Number(last.has(b.id)))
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
	const commands = own ? `Commands (${own} changed)` : "Commands";
	return (
		<Row
			lead={<FolderGit2 className="size-4 text-text-3" aria-hidden />}
			label={name}
			meta={<Text overflow="wrap">{m.path}</Text>}
			wholeMeta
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
							aria-label={`${commands} for ${name}`}
							onClick={() => setOpen(!open)}
							data-testid="project-repository-commands"
						>
							{commands}
						</Button>
					)}
					{edit && m.missing && (
						<BrowseButton
							folderOnly
							label="Locate"
							ariaLabel={`Locate ${name}`}
							disabled={edit.pending}
							pending={edit.pending}
							error={edit.locateError(m.id)}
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
			below={
				open && !m.ignored && <MemberSettingsRows data={settings} member={m} />
			}
			testId="project-repository"
		/>
	);
}
