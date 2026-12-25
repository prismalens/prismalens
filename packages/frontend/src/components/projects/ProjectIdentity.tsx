// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository } from "@prismalens/contracts";
import { useState } from "react";
import { MutationError } from "@/components/shared/MutationError";
import { PathWhole } from "@/components/shared/PathTail";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOperator } from "@/hooks/use-operator";
import {
	useOpenProjectFolder,
	useRenameProject,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { PROJECT_SETTINGS_ANCHOR } from "@/lib/project-source";
import { terminalStore, useTerminalState } from "@/lib/terminal/store";
import { useTerminalCheck } from "@/lib/terminal/use-terminal-availability";

/** The project's name and folder; a "Project settings" link lands here. */
export function ProjectIdentity({
	project,
	gone,
}: {
	project: Pick<Repository, "id" | "fullName" | "url" | "sourceKind">;
	gone: boolean;
}) {
	const { managesPairing: host } = useOperator();
	const rename = useRenameProject();
	const open = useOpenProjectFolder();
	const hasPanel = useTerminalState((s) => s.hosts > 0);
	const [draft, setDraft] = useState<string | null>(null);
	const name = draft ?? project.fullName;
	const next = name.trim();
	const save = () => {
		if (!next || next === project.fullName || rename.isPending) return;
		const sent = draft;
		// A name typed while this one saves is a new draft, not this one.
		rename.mutate(
			{ id: project.id, name: next },
			{ onSuccess: () => setDraft((now) => (now === sent ? null : now)) },
		);
	};
	const openFolder = () => open.mutate({ id: project.id });
	return (
		<SettingGroup title="Project" testId={PROJECT_SETTINGS_ANCHOR}>
			<Pool>
				<SettingRow
					label="Name"
					description="Its name in PrismaLens, not its folder's."
					testId="project-setting-name"
					below={<MutationError error={rename.error} className="mt-2" />}
				>
					<form
						className="flex items-center gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							save();
						}}
					>
						<Input
							aria-label="Project name"
							value={name}
							maxLength={200}
							onChange={(e) => setDraft(e.target.value)}
							className="min-w-0 sm:w-56"
						/>
						{draft !== null && next !== project.fullName && (
							<Button
								type="submit"
								size="sm"
								disabled={!next || rename.isPending}
								data-testid="project-setting-name-save"
							>
								Save
							</Button>
						)}
					</form>
				</SettingRow>
				{project.sourceKind === "folder" && (
					<SettingRow
						label="Folder"
						description={
							<span className="font-mono">
								<PathWhole path={project.url} />
							</span>
						}
						wholeDescription
						testId="project-setting-folder"
						below={<MutationError error={open.error} className="mt-2" />}
					>
						{hasPanel && !gone && <OpenTerminal project={project.id} />}
						{host && !gone && (
							<Button
								size="sm"
								variant="secondary"
								disabled={open.isPending}
								onClick={openFolder}
								data-testid="project-open-folder"
							>
								Open folder
							</Button>
						)}
					</SettingRow>
				)}
			</Pool>
		</SettingGroup>
	);
}

/** Only a folder on this machine draws it, so no other project asks whether a terminal can open. */
function OpenTerminal({ project }: { project: string }) {
	const { availability, failed, retry } = useTerminalCheck();
	if (failed)
		return (
			<Problem
				text="Couldn't check for a terminal."
				onRetry={retry}
				className="py-0"
			/>
		);
	if (!availability?.available) return null;
	return (
		<Button
			size="sm"
			variant="secondary"
			onClick={() => terminalStore.openProject(project)}
			data-testid="project-open-terminal"
		>
			Open terminal
		</Button>
	);
}

/** Last on the page. Removing hides the project; nothing is deleted from the disk. */
export function RemoveProjectSection({ onRemove }: { onRemove: () => void }) {
	return (
		<SettingGroup title="Remove" testId="project-remove-section">
			<Pool>
				<SettingRow
					label="Remove project"
					description={
						<>
							Takes the project, its threads and its schedules out of
							PrismaLens. Files on disk are not touched, and adding the same
							project again brings them back.
						</>
					}
					wholeDescription
					testId="project-remove-row"
				>
					<Button
						variant="danger"
						size="sm"
						onClick={onRemove}
						data-testid="project-remove"
					>
						Remove project
					</Button>
				</SettingRow>
			</Pool>
		</SettingGroup>
	);
}
