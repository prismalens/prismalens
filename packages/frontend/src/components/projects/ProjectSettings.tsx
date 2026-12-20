// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type ProjectKind,
	type ProjectSettingKey,
	type ProjectSettings,
	type ProjectValues,
	type WorkIn,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Read } from "@/components/kit/Read";
import { settingOf } from "@/components/kit/registry";
import {
	describeField,
	FIELDS,
	FieldEditor,
	HELP,
} from "@/components/run-workspace/WorkspaceFields";
import { MutationError } from "@/components/shared/MutationError";
import { Pool } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	useProjectSettings,
	useUpdateProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import { BrowseButton } from "./AddProjectDialog";

type FieldKey = Exclude<ProjectSettingKey, "workIn">;

/** Saved as picked; the other fields are typed, so they wait for Save. */
const PICKED: readonly FieldKey[] = ["submodules"];

const ORDER: readonly FieldKey[] = [
	"location",
	"branchPrefix",
	"setup",
	"teardown",
	"copyIn",
	"submodules",
];

const WORK_IN: Record<WorkIn, string> = {
	worktree: "New worktree",
	checkout: "My checkout",
};

/** A whole run-workspace value for the shared editors; only this project's fields are shown. */
const shared = (values: ProjectValues) => ({
	...DEFAULT_RUN_WORKSPACE_SETTINGS,
	...values,
});

/** The project's own values over the app's: each says where it comes from and what Reset brings back. */
export function ProjectSettingsSection({
	id,
	kind,
}: {
	id: string;
	kind: ProjectKind;
}) {
	const read = useRead("Project settings", useProjectSettings(id));
	if (kind === "folder")
		return (
			<SettingGroup
				title="New threads"
				description="Threads work in this folder itself, so it has no worktree settings."
				testId="project-new-threads"
			>
				{null}
			</SettingGroup>
		);
	return (
		<Read read={read} failed="Could not load project settings." empty={null}>
			{(data) => <ProjectSettingsRows data={data} kind={kind} />}
		</Read>
	);
}

export function ProjectSettingsRows({
	data,
	kind,
}: {
	data: ProjectSettings;
	kind: ProjectKind;
}) {
	const local = kind === "repo";
	return (
		<>
			{local && (
				<SettingGroup title="New threads" testId="project-new-threads">
					<Pool>
						<WorkInRow data={data} />
					</Pool>
				</SettingGroup>
			)}
			<SettingGroup
				title="Worktrees"
				testId="project-worktrees"
				description={
					data.canEdit ? (
						<>
							For new threads here. Anything not set follows the{" "}
							<Link
								to="/settings"
								search={{ tab: "runs" }}
								hash="run-workspace-settings"
								className="text-accent"
							>
								app's settings
							</Link>
							.
						</>
					) : (
						"Only the owner can change these: setup and teardown run commands on the host."
					)
				}
			>
				<Pool>
					{ORDER.filter((f) => local || f !== "copyIn").map((field) => (
						<FieldRow key={field} field={field} data={data} />
					))}
				</Pool>
			</SettingGroup>
		</>
	);
}

/** "From app", or what Reset would bring back. */
function Origin({
	own,
	app,
	help,
}: {
	own: boolean;
	app: string;
	help: string;
}) {
	return (
		<>
			<span className="text-text-2" data-testid="setting-origin">
				{own ? `Project override. App: ${app}` : "From app"}
			</span>
			<span className="block">{help}</span>
		</>
	);
}

function WorkInRow({ data }: { data: ProjectSettings }) {
	const update = useUpdateProjectSettings(data.id);
	const entry = settingOf("runs.newThreadsWorkIn");
	const own = data.override.workIn !== undefined;
	const { id, revision } = data;
	return (
		<SettingRow
			label={entry.label}
			description={
				<Origin
					own={own}
					app={WORK_IN[data.app.workIn]}
					help="Picking another in the message box changes it here too."
				/>
			}
			testId="project-setting-workIn"
			wholeDescription
			changed={own}
			onReset={
				data.canEdit && !update.isPending
					? () => update.mutate({ id, revision, reset: ["workIn"] })
					: undefined
			}
			below={<MutationError error={update.error} className="mt-2" />}
		>
			<Select
				value={data.effective.workIn}
				disabled={!data.canEdit || update.isPending}
				onValueChange={(v) =>
					update.mutate({ id, revision, set: { workIn: v as WorkIn } })
				}
			>
				<SelectTrigger aria-label={entry.label}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{(Object.keys(WORK_IN) as WorkIn[]).map((w) => (
						<SelectItem key={w} value={w}>
							{WORK_IN[w]}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}

function FieldRow({ field, data }: { field: FieldKey; data: ProjectSettings }) {
	const update = useUpdateProjectSettings(data.id);
	const { id, revision, canEdit, defaultLocation } = data;
	const label = FIELDS.find((f) => f.key === field)?.label ?? field;
	const own = data.override[field] !== undefined;
	const saved = JSON.stringify(data.effective[field]);
	// Null until something is typed, so a value changed elsewhere shows unless it would cover a draft.
	const [draft, setDraft] = useState<ProjectValues | null>(null);
	const dirty = !!draft && JSON.stringify(draft[field]) !== saved;
	useEffect(() => {
		if (draft && JSON.stringify(draft[field]) === saved) setDraft(null);
	}, [draft, field, saved]);
	const save = (values: ProjectValues) =>
		update.mutate(
			{ id, revision, set: { [field]: values[field] } },
			{ onSuccess: () => setDraft(null) },
		);
	const change = (values: ProjectValues) =>
		PICKED.includes(field) ? save(values) : setDraft(values);
	const value = { ...data.effective, ...(draft && { [field]: draft[field] }) };
	return (
		<SettingRow
			label={label}
			description={
				<Origin
					own={own}
					app={describeField(field, shared(data.app), defaultLocation)}
					help={HELP[field]}
				/>
			}
			testId={`project-setting-${field}`}
			wholeDescription
			changed={own}
			onReset={
				canEdit && !update.isPending
					? () =>
							update.mutate(
								{ id, revision, reset: [field] },
								{ onSuccess: () => setDraft(null) },
							)
					: undefined
			}
			below={
				<div className="mt-2 grid gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<div className="min-w-0 flex-1 basis-64">
							<FieldEditor
								field={field}
								value={shared(value)}
								defaultLocation={defaultLocation}
								onChange={(k, v) => change({ ...value, [k]: v })}
								disabled={!canEdit || update.isPending}
							/>
						</div>
						{field === "location" && canEdit && (
							<BrowseButton
								folderOnly
								onPick={(location) => change({ ...value, location })}
								testId="project-location-browse"
							/>
						)}
					</div>
					{dirty && (
						<div className="flex items-center gap-2">
							<Button
								size="sm"
								disabled={update.isPending}
								onClick={() => save(value)}
								data-testid={`project-setting-${field}-save`}
							>
								Save
							</Button>
							<Button
								size="sm"
								variant="text"
								disabled={update.isPending}
								onClick={() => setDraft(null)}
							>
								Discard
							</Button>
						</div>
					)}
					<MutationError error={update.error} />
				</div>
			}
		/>
	);
}
