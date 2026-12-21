// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectKind, ProjectMember } from "@prismalens/contracts";
import { FolderGit2 } from "lucide-react";
import { Read } from "@/components/kit/Read";
import { Text } from "@/components/kit/Text";
import { shortPaths } from "@/components/run-workspace/WorkspacePicker";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Empty } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import {
	useProjectMembers,
	useProjectScan,
	useProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import { getErrorMessage } from "@/lib/get-error-message";
import { BrowseButton } from "./AddProjectDialog";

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
	const { add, remove } = useProjectMembers();
	// Each action clears the other's message, so what shows is about the last one.
	const edit = {
		add: (path: string) => {
			remove.reset();
			add.reset();
			return add.mutateAsync({ id, path });
		},
		remove: (memberId: string) => {
			add.reset();
			remove.mutate({ id, memberId });
		},
		pending: add.isPending || remove.isPending,
		addError: add.error ? getErrorMessage(add.error) : null,
		error: remove.error,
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
					plain={kind === "folder"}
					partial={!!scan.data?.partial || scan.isError}
				/>
			)}
		</Read>
	);
}

export function RepositoryList({
	members,
	plain,
	partial,
	edit,
}: {
	members: readonly ProjectMember[];
	/** Absent where this device can't change them. */
	edit?: {
		/** Its promise keeps Add folder's dialog open, with the refusal shown there. */
		add: (path: string) => Promise<unknown>;
		remove: (memberId: string) => void;
		pending: boolean;
		addError: string | null;
		error: Error | null;
	};
	plain: boolean;
	partial: boolean;
}) {
	const short = shortPaths(members.map((m) => m.path));
	return (
		<SettingGroup
			title="Repositories"
			count={members.length || undefined}
			testId="project-repositories"
			description={`Repositories inside this folder are included automatically. A thread works in ${plain ? "this folder" : "the project's own repository"}; it does not open folders added from elsewhere yet.`}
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
					{members.map((m) => (
						<Row
							key={m.id}
							lead={<FolderGit2 className="size-4 text-text-3" aria-hidden />}
							label={short.get(m.path)}
							meta={<Text overflow="wrap">{m.path}</Text>}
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
									{edit && (m.added || m.missing) && (
										<Button
											variant="text"
											size="sm"
											aria-label={`Remove ${short.get(m.path)} from this project`}
											disabled={edit.pending}
											onClick={() => edit.remove(m.id)}
											data-testid="project-repository-remove"
										>
											Remove
										</Button>
									)}
								</>
							}
							wholeMeta
							testId="project-repository"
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
