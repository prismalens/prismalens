// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type ProjectKind,
	type ProjectMember,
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
	useProjectMembers,
	useProjectSettings,
	useUpdateProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import { BrowseButton } from "./AddProjectDialog";

type FieldKey = Exclude<ProjectSettingKey, "workIn">;

/** One repository may set its own; the others are the project's. */
const MEMBER_FIELDS = ["setup", "teardown", "copyIn"] as const;
type MemberField = (typeof MEMBER_FIELDS)[number];

/** The project opens repositories as a set: it holds one besides its own folder. */
export const opensSeveral = (members: readonly ProjectMember[]) =>
	members.some((m) => !m.ignored && m.relative !== "");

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
	const settings = useProjectSettings(id);
	const read = useRead("Project settings", settings);
	if (
		kind === "folder" &&
		settings.data &&
		!opensSeveral(settings.data.members)
	)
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
	const local = kind !== "remote";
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
						<ProjectFieldRow key={field} field={field} data={data} />
					))}
				</Pool>
			</SettingGroup>
		</>
	);
}

/** One repository's own commands over the project's. */
export function MemberSettingsRows({
	data,
	member,
}: {
	data: ProjectSettings;
	member: ProjectMember;
}) {
	return (
		<div data-testid="member-settings">
			{MEMBER_FIELDS.map((field) => (
				<MemberFieldRow key={field} field={field} data={data} member={member} />
			))}
		</div>
	);
}

function MemberFieldRow({
	field,
	data,
	member,
}: {
	field: MemberField;
	data: ProjectSettings;
	member: ProjectMember;
}) {
	const { update } = useProjectMembers();
	const at = { id: data.id, memberId: member.id, revision: data.revision };
	return (
		<FieldRow
			field={field}
			data={data}
			from={{
				testId: `member-setting-${field}`,
				own: member.override[field] !== undefined,
				value: { ...data.effective, ...member.override },
				base: data.effective,
				words: ["From project", "Repository override. Project"],
				save: (set, done) => update.mutate({ ...at, set }, { onSuccess: done }),
				reset: (done) =>
					update.mutate({ ...at, reset: [field] }, { onSuccess: done }),
				pending: update.isPending,
				error: update.error,
			}}
		/>
	);
}

/** "From app", or what Reset would bring back. */
function Origin({
	own,
	app,
	help,
	words: [inherits, overrides] = ["From app", "Project override. App"],
}: {
	own: boolean;
	app: string;
	help: string;
	words?: readonly [string, string];
}) {
	return (
		<>
			<span className="text-text-2" data-testid="setting-origin">
				{own ? `${overrides}: ${app}` : inherits}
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

/** Where a field's value is kept, and what Reset brings back. */
interface FieldSource {
	testId: string;
	own: boolean;
	value: ProjectValues;
	base: ProjectValues;
	words?: readonly [string, string];
	save: (set: Partial<ProjectValues>, done: () => void) => void;
	reset: (done: () => void) => void;
	pending: boolean;
	error: Error | null;
}

function ProjectFieldRow({
	field,
	data,
}: {
	field: FieldKey;
	data: ProjectSettings;
}) {
	const update = useUpdateProjectSettings(data.id);
	const { id, revision } = data;
	return (
		<FieldRow
			field={field}
			data={data}
			from={{
				testId: `project-setting-${field}`,
				own: data.override[field] !== undefined,
				value: data.effective,
				base: data.app,
				save: (set, done) =>
					update.mutate({ id, revision, set }, { onSuccess: done }),
				reset: (done) =>
					update.mutate({ id, revision, reset: [field] }, { onSuccess: done }),
				pending: update.isPending,
				error: update.error,
			}}
		/>
	);
}

function FieldRow({
	field,
	data,
	from,
}: {
	field: FieldKey;
	data: ProjectSettings;
	from: FieldSource;
}) {
	const { canEdit, defaultLocation } = data;
	const { own, pending, testId } = from;
	const label = FIELDS.find((f) => f.key === field)?.label ?? field;
	const saved = JSON.stringify(from.value[field]);
	// Null until something is typed, so a value changed elsewhere shows unless it would cover a draft.
	const [draft, setDraft] = useState<ProjectValues | null>(null);
	const dirty = !!draft && JSON.stringify(draft[field]) !== saved;
	useEffect(() => {
		if (draft && JSON.stringify(draft[field]) === saved) setDraft(null);
	}, [draft, field, saved]);
	const save = (values: ProjectValues) =>
		from.save({ [field]: values[field] }, () => setDraft(null));
	const change = (values: ProjectValues) =>
		PICKED.includes(field) ? save(values) : setDraft(values);
	const value = { ...from.value, ...(draft && { [field]: draft[field] }) };
	return (
		<SettingRow
			label={label}
			description={
				<Origin
					own={own}
					app={describeField(field, shared(from.base), defaultLocation)}
					help={HELP[field]}
					words={from.words}
				/>
			}
			testId={testId}
			wholeDescription
			changed={own}
			onReset={
				canEdit && !pending ? () => from.reset(() => setDraft(null)) : undefined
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
								disabled={!canEdit || pending}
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
								disabled={pending}
								onClick={() => save(value)}
								data-testid={`${testId}-save`}
							>
								Save
							</Button>
							<Button
								size="sm"
								variant="text"
								disabled={pending}
								onClick={() => setDraft(null)}
							>
								Discard
							</Button>
						</div>
					)}
					<MutationError error={from.error} />
				</div>
			}
		/>
	);
}
