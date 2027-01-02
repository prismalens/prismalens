// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type ProjectKind,
	type ProjectMember,
	type ProjectSettingKey,
	type ProjectSettings,
	type ProjectValues,
	projectKindOf,
	type Repository,
	type WorkIn,
} from "@prismalens/wire";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { Read } from "@/components/kit/Read";
import {
	DEFAULT_PREFIX,
	FieldEditor,
} from "@/components/run-workspace/WorkspaceFields";
import { PrDefaults } from "@/components/settings/SourceDisplaySettings";
import { MutationError } from "@/components/shared/MutationError";
import { PathTail } from "@/components/shared/PathTail";
import { Press } from "@/components/shared/Press";
import {
	PANEL_ROW,
	SettingGroup,
	SettingRow,
} from "@/components/shared/SettingRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { PROJECT_SETTINGS_ANCHOR } from "@/lib/project-source";
import { BrowseButton } from "./AddProjectDialog";

type FieldKey = Exclude<ProjectSettingKey, "workIn">;

/** One repository may set its own; the others are the project's. */
const MEMBER_FIELDS = ["setup", "teardown", "copyIn"] as const;
type MemberField = (typeof MEMBER_FIELDS)[number];

/** The project opens repositories as a set: it holds one besides its own folder. */
export const opensSeveral = (members: readonly ProjectMember[]) =>
	members.some((m) => !m.ignored && m.relative !== "");

const ORDER: readonly FieldKey[] = [
	"branchPrefix",
	"location",
	"copyIn",
	"submodules",
];

const WORK_IN: Record<WorkIn, string> = {
	worktree: "New worktree",
	checkout: "My checkout",
};
const SUBMODULES: Record<ProjectValues["submodules"], string> = {
	skip: "Skip",
	"top-level": "Top level",
	recursive: "All",
};

/** Each row's name and what it does, for its hint. */
const ABOUT: Record<FieldKey, [label: string, help: string]> = {
	branchPrefix: ["Branch prefix", "What a new thread's branch starts with."],
	location: [
		"Worktrees are made in",
		"The folder that holds every new worktree.",
	],
	copyIn: [
		"Files copied in",
		"Files git ignores, such as .env, that a new worktree needs.",
	],
	submodules: ["Submodules", "Whether a new worktree checks them out."],
	setup: [
		"Setup command",
		"Runs when a worktree is made, before the agent starts. Cancelled after 5 minutes with no output.",
	],
	teardown: [
		"Teardown command",
		"Runs before a worktree is removed, for 60 seconds at most.",
	],
};
/** A saved value that can't be read, and what applies instead. */
function Unreadable({ instead }: { instead: string }) {
	return (
		<p className="text-meta text-danger" data-testid="setting-unreadable">
			The saved value can't be read, so {instead}.
		</p>
	);
}

const OWNER_ONLY = "Only the owner can change these.";

/** What a project's new threads start with; a plain folder has nothing to set. */
export function ProjectSettingsSection({ project }: { project: Repository }) {
	const settings = useProjectSettings(project.id);
	const read = useRead("Project settings", settings);
	const kind = projectKindOf(project);
	if (
		kind === "folder" &&
		!(settings.data && opensSeveral(settings.data.members))
	)
		return null;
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
		<SettingGroup
			panel
			title="New threads"
			testId={PROJECT_SETTINGS_ANCHOR}
			description={data.canEdit ? undefined : OWNER_ONLY}
		>
			{local && <WorkInRow data={data} />}
			{ORDER.filter((f) => local || f !== "copyIn").map((field) => (
				<ProjectFieldRow key={field} field={field} data={data} />
			))}
			<PrDefaults projectId={data.id} />
		</SettingGroup>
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
				anchor: `member-setting-${field}-${member.id}`,
				own: member.override[field] !== undefined,
				unreadable: member.unreadable?.includes(field) && "the project's",
				value: { ...data.effective, ...member.override },
				base: data.effective,
				save: (set, base, on) =>
					update.mutate({ ...at, revision: base ?? at.revision, set }, on),
				reset: (on) => update.mutate({ ...at, reset: [field] }, on),
				pending: update.isPending,
				error: update.error,
			}}
		/>
	);
}

function WorkInRow({ data }: { data: ProjectSettings }) {
	const update = useUpdateProjectSettings(data.id);
	const { id, revision } = data;
	const unreadable = data.unreadable?.includes("workIn");
	const own = data.override.workIn !== undefined || !!unreadable;
	return (
		<SettingRow
			className={PANEL_ROW}
			label="Work in"
			description="Where this project's new threads start. Picking another when you start one is for that thread only."
			testId="project-setting-workIn"
			changed={own}
			onReset={
				data.canEdit && !update.isPending
					? () => update.mutate({ id, revision, reset: ["workIn"] })
					: undefined
			}
			below={
				(unreadable || update.error) && (
					<div className="grid gap-2">
						{unreadable && <Unreadable instead="the app's is used" />}
						<MutationError error={update.error} />
					</div>
				)
			}
		>
			<Select
				value={
					(update.isPending && update.variables?.set?.workIn) ||
					data.effective.workIn
				}
				disabled={!data.canEdit || update.isPending}
				onValueChange={(v) =>
					update.mutate({ id, revision, set: { workIn: v as WorkIn } })
				}
			>
				<SelectTrigger aria-label="Work in">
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

/** What a finished write calls back. */
interface Done {
	onSuccess: () => void;
	onError: () => void;
}

/** Where a field's value is kept, and what Reset brings back. */
interface FieldSource {
	testId: string;
	anchor?: string;
	own: boolean;
	/** Whose value applies because the saved one can't be read. */
	unreadable?: string | false;
	value: ProjectValues;
	base: ProjectValues;
	/** `base` is the revision the edit was made on; null sends the current one. */
	save: (set: Partial<ProjectValues>, base: number | null, on: Done) => void;
	reset: (on: Done) => void;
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
				unreadable: data.unreadable?.includes(field) && "the app's",
				value: data.effective,
				base: data.app,
				save: (set, base, on) =>
					update.mutate({ id, revision: base ?? revision, set }, on),
				reset: (on) => update.mutate({ id, revision, reset: [field] }, on),
				pending: update.isPending,
				error: update.error,
			}}
		/>
	);
}

/** What was typed and the revision it was typed on; null once the server refused it, so the next save sends the new one. */
interface Draft {
	value: ProjectValues;
	base: number | null;
}

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

/** One setting: a pick saves at once, and a field when it is left or Enter is pressed. */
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
	const { unreadable, pending, testId, value: saved, base } = from;
	const own = from.own || !!unreadable;
	const [label, help] = ABOUT[field];
	// Null until something is typed, so a value changed elsewhere shows unless it would cover a draft.
	const [draft, setDraft] = useState<Draft | null>(null);
	const dirty = !!draft && !same(draft.value[field], saved[field]);
	useEffect(() => {
		if (draft && same(draft.value[field], saved[field])) setDraft(null);
	}, [draft, field, saved]);
	const save = (d: Draft) => {
		if (pending || same(d.value[field], saved[field])) return setDraft(null);
		const on: Done = {
			onSuccess: () => setDraft((now) => (now === d ? null : now)),
			onError: () =>
				setDraft((now) => (now === d ? { ...d, base: null } : now)),
		};
		setDraft(d);
		// The inherited value is not the project's own choice: it follows the app again.
		if (own && same(d.value[field], base[field])) from.reset(on);
		else from.save({ [field]: d.value[field] }, d.base, on);
	};
	const next = <K extends FieldKey>(v: ProjectValues[K]): Draft => ({
		value: { ...saved, [field]: v },
		base: draft ? draft.base : data.revision,
	});
	const value = { ...saved, ...(draft && { [field]: draft.value[field] }) };
	const leave = () => draft && save(draft);
	const off = !canEdit || pending;
	const wide = field === "setup" || field === "teardown";
	const refused = dirty && !pending && !!from.error;
	const control = {
		branchPrefix: () => (
			<span className="flex items-center gap-1 font-mono text-body text-text-3">
				<Input
					aria-label={label}
					value={
						draft ? value.branchPrefix : value.branchPrefix || DEFAULT_PREFIX
					}
					maxLength={60}
					disabled={!canEdit}
					onChange={(e) =>
						setDraft(next<"branchPrefix">(e.target.value.replace(/\s/g, "-")))
					}
					onBlur={leave}
					onKeyDown={(e) => e.key === "Enter" && leave()}
					className="w-24 pr-0 text-right font-mono max-md:w-16"
				/>
				/fix-login
			</span>
		),
		location: () => (
			<>
				<PathTail
					path={value.location ?? defaultLocation}
					className="max-w-64 font-mono text-meta text-text-2"
				/>
				{canEdit && (
					<BrowseButton
						folderOnly
						size="sm"
						icon={false}
						label="Browse…"
						disabled={pending}
						onPick={(location) => save(next<"location">(location))}
						testId="project-location-browse"
					/>
				)}
			</>
		),
		copyIn: () => (
			<CopyIn
				value={value.copyIn}
				disabled={off}
				onChange={(v) => save(next<"copyIn">(v))}
			/>
		),
		submodules: () => (
			<Select
				value={value.submodules}
				disabled={off}
				onValueChange={(v) =>
					save(next<"submodules">(v as ProjectValues["submodules"]))
				}
			>
				<SelectTrigger aria-label={label}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{(Object.keys(SUBMODULES) as ProjectValues["submodules"][]).map(
						(k) => (
							<SelectItem key={k} value={k}>
								{SUBMODULES[k]}
							</SelectItem>
						),
					)}
				</SelectContent>
			</Select>
		),
	};
	return (
		<SettingRow
			className={PANEL_ROW}
			label={label}
			description={help}
			testId={testId}
			anchor={from.anchor}
			// With Reset there too, a phone has no room for all of it on one line.
			besideOnPhone={field === "branchPrefix" && !own}
			changed={own}
			onReset={
				canEdit && !pending
					? () =>
							from.reset({ onSuccess: () => setDraft(null), onError: () => {} })
					: undefined
			}
			below={
				(wide || unreadable || from.error) && (
					<div className="grid gap-2">
						{unreadable && (
							<Unreadable
								instead={wide ? "no command runs" : `${unreadable} is used`}
							/>
						)}
						{(field === "setup" || field === "teardown") && (
							<fieldset
								aria-label={label}
								onBlur={(e) => {
									if (!e.currentTarget.contains(e.relatedTarget)) leave();
								}}
								onKeyDown={(e) => e.key === "Enter" && leave()}
							>
								<FieldEditor
									field={field}
									value={{ ...DEFAULT_RUN_WORKSPACE_SETTINGS, ...value }}
									defaultLocation={defaultLocation}
									onChange={(_, v) =>
										setDraft(next(v as ProjectValues["setup"]))
									}
									disabled={!canEdit}
								/>
							</fieldset>
						)}
						<MutationError error={from.error} />
						{refused && (
							<div className="flex items-center gap-2">
								<Button
									size="sm"
									onClick={leave}
									data-testid={`${testId}-save`}
								>
									Save
								</Button>
								<Button size="sm" variant="text" onClick={() => setDraft(null)}>
									Discard
								</Button>
							</div>
						)}
					</div>
				)
			}
		>
			{field === "setup" || field === "teardown" ? null : control[field]()}
		</SettingRow>
	);
}

/** The files a new worktree gets: each with its own way out, and a field that adds one. */
function CopyIn({
	value,
	disabled,
	onChange,
}: {
	value: readonly string[];
	disabled: boolean;
	onChange: (v: string[]) => void;
}) {
	const [typed, setTyped] = useState("");
	const add = () => {
		const path = typed.trim();
		if (!path) return;
		setTyped("");
		if (!value.includes(path)) onChange([...value, path]);
	};
	return (
		<span className="flex flex-wrap items-center justify-end gap-1">
			{value.map((path) => (
				<span
					key={path}
					className="flex h-6 items-center gap-0.5 rounded-control bg-surface-3 pl-2 font-mono text-meta text-text-1 touch:h-9"
					data-testid="copy-in"
				>
					{path}
					<Press
						aria-label={`Don't copy ${path}`}
						disabled={disabled}
						onClick={() => onChange(value.filter((v) => v !== path))}
						className="flex size-6 items-center justify-center rounded-control text-text-3 hover:text-text-1 touch:size-9"
					>
						<X aria-hidden className="size-3" />
					</Press>
				</span>
			))}
			<Input
				aria-label="Add a file to copy"
				placeholder="Add a file"
				value={typed}
				disabled={disabled}
				onChange={(e) => setTyped(e.target.value)}
				onBlur={add}
				onKeyDown={(e) => e.key === "Enter" && add()}
				className="w-28 text-right font-mono"
			/>
		</span>
	);
}
