// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a connected app may do: read or work, how far without asking, and where. */
import { ACCESS_LEVELS, type AccessLevel } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	ACCESS_LEVEL_LINE,
	type ToolClientLimits,
} from "@prismalens/contracts";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { KitPopover } from "@/components/kit/Popover";
import { Confirm } from "@/components/shared/Confirm";
import { SettingRow } from "@/components/shared/SettingRow";
import { Loading, Problem } from "@/components/shared/State";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useAllRepositories } from "@/lib/api/hooks";
import { cn } from "@/lib/utils";
import { type ProjectNames, projectsLine, SCOPE_LABEL } from "./app-text";

/** Past this many projects the list has a search box. */
const SEARCH_FROM = 8;

/** The projects an app can be limited to; `null` while they load. */
export interface ProjectList {
	projects: readonly { id: string; name: string }[] | null;
	failed: (() => void) | null;
}

export function useProjectList(): ProjectList {
	const all = useAllRepositories();
	const rows = all.data?.data;
	const projects = useMemo(
		() => rows?.map((p) => ({ id: p.id, name: p.fullName })) ?? null,
		[rows],
	);
	return { projects, failed: all.failure?.retry ?? null };
}

export const useProjectNames = ({ projects }: ProjectList): ProjectNames =>
	useMemo(
		() => new Map(projects?.map((p) => [p.id, p.name] as const)),
		[projects],
	);

function ScopeSelect({
	value,
	onChange,
	disabled,
}: {
	value: ToolClientLimits["scope"];
	onChange: (scope: ToolClientLimits["scope"]) => void;
	disabled?: boolean;
}) {
	return (
		<Select
			value={value}
			onValueChange={(v) => onChange(v as ToolClientLimits["scope"])}
			disabled={disabled}
		>
			<SelectTrigger aria-label="Threads" data-testid="app-scope">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{Object.entries(SCOPE_LABEL).map(([scope, label]) => (
					<SelectItem key={scope} value={scope}>
						{label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** Each level carries its line: its name alone doesn't say what it allows. */
function LevelSelect({
	value,
	onChange,
	disabled,
}: {
	value: AccessLevel;
	onChange: (level: AccessLevel) => void;
	disabled?: boolean;
}) {
	return (
		<Select
			value={value}
			onValueChange={(v) => onChange(v as AccessLevel)}
			disabled={disabled}
		>
			<SelectTrigger aria-label="Highest permission" data-testid="app-level">
				<SelectValue>{ACCESS_LEVEL_LABEL[value]}</SelectValue>
			</SelectTrigger>
			<SelectContent className="max-w-[calc(100vw-16px)]">
				{ACCESS_LEVELS.map((level) => (
					<SelectItem
						key={level}
						value={level}
						textValue={ACCESS_LEVEL_LABEL[level]}
						className="h-auto py-1.5"
					>
						{ACCESS_LEVEL_LABEL[level]}
						<span className="block text-meta text-text-2">
							{ACCESS_LEVEL_LINE[level]}
						</span>
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function ProjectsPicker({
	value,
	onChange,
	list,
	disabled,
}: {
	value: ToolClientLimits["projects"];
	onChange: (projects: ToolClientLimits["projects"]) => void;
	list: ProjectList;
	disabled?: boolean;
}) {
	const [search, setSearch] = useState("");
	const names = useProjectNames(list);
	const text = projectsLine(value, names);
	const query = search.trim().toLowerCase();
	const { projects } = list;
	const box = (
		key: string,
		label: string,
		checked: boolean,
		set: (on: boolean) => void,
	) => (
		<label
			key={key}
			className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-control px-2 text-body text-text-1 hover:bg-surface-3 touch:min-h-12"
		>
			<Checkbox checked={checked} onCheckedChange={(v) => set(v === true)} />
			<span className="min-w-0 wrap-anywhere">{label}</span>
		</label>
	);
	return (
		<KitPopover
			family="picker"
			align="end"
			label="Projects"
			onOpenChange={(open) => {
				if (!open) setSearch("");
			}}
			trigger={
				<button
					type="button"
					disabled={disabled}
					aria-label={`Projects: ${text}`}
					className="inline-flex h-7 w-fit max-w-full min-w-0 items-center gap-1.5 rounded-control px-2 text-body font-medium text-text-2 outline-none transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-surface-3 data-[state=open]:text-text-1"
					data-testid="app-projects"
				>
					<span className="min-w-0 truncate">{text}</span>
					<ChevronDown
						aria-hidden
						className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
					/>
				</button>
			}
		>
			<div className="p-1" data-testid="app-projects-list">
				{box("all", "All projects", value === null, (on) =>
					onChange(on ? null : []),
				)}
				<div className="-mx-1 my-1 h-px bg-hairline" />
				{projects && projects.length > SEARCH_FROM && (
					<Input
						type="search"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						placeholder="Search projects"
						aria-label="Search projects"
						className="mb-1 h-8"
					/>
				)}
				{list.failed && (
					<Problem
						text="Could not read your projects"
						onRetry={list.failed}
						className="px-2"
					/>
				)}
				{!projects && !list.failed && <Loading rows={3} className="px-2" />}
				{projects?.length === 0 && (
					<p className="px-2 py-1.5 text-body text-text-3">No projects yet</p>
				)}
				<div className="max-h-60 overflow-y-auto">
					{projects
						?.filter((p) => p.name.toLowerCase().includes(query))
						.map((p) =>
							box(p.id, p.name, value?.includes(p.id) ?? false, (on) =>
								onChange(
									on
										? [...(value ?? []), p.id]
										: (value ?? []).filter((id) => id !== p.id),
								),
							),
						)}
				</div>
			</div>
		</KitPopover>
	);
}

/** Every change goes straight on, except Full access, which the person confirms first. */
function useLimitChange(
	name: string,
	value: ToolClientLimits,
	onChange: (limits: ToolClientLimits) => void | Promise<unknown>,
) {
	const [asking, setAsking] = useState(false);
	// The caller shows a change that failed; only the confirm waits for it.
	const send = (limits: ToolClientLimits) =>
		void Promise.resolve(onChange(limits)).catch(() => {});
	return {
		send,
		pick: (level: AccessLevel) =>
			level === "full-access" ? setAsking(true) : send({ ...value, level }),
		confirm: (
			<Confirm
				open={asking}
				onOpenChange={setAsking}
				title={`Give ${name} full access?`}
				description="Threads it starts can delete files, push and run any command without asking you."
				confirmLabel="Give full access"
				onConfirm={async () => {
					await onChange({ ...value, level: "full-access" });
				}}
				testId="app-full-access"
			/>
		),
	};
}

interface LimitsProps {
	name: string;
	value: ToolClientLimits;
	onChange: (limits: ToolClientLimits) => void | Promise<unknown>;
	list: ProjectList;
	disabled?: boolean;
}

/** The three limits side by side, for a request in its row; `stacked` on the sign-in page. */
export function LimitGrid({
	name,
	value,
	onChange,
	list,
	stacked,
	disabled,
}: LimitsProps & { stacked?: boolean }) {
	const change = useLimitChange(name, value, onChange);
	const cell = (label: string, control: ReactNode) => (
		<div
			className={cn(
				"flex min-h-8 min-w-0 items-center justify-between gap-3 [&>button]:-mr-2",
				!stacked &&
					"sm:flex-col sm:items-start sm:justify-start sm:gap-0.5 sm:[&>button]:mr-0 sm:[&>button]:-ml-2",
			)}
		>
			<span className="shrink-0 text-meta text-text-3">{label}</span>
			{control}
		</div>
	);
	return (
		<div data-testid="app-limits">
			<div
				className={cn(
					"grid gap-x-4 gap-y-1",
					!stacked && "sm:grid-cols-[1.3fr_1.2fr_1fr]",
				)}
			>
				{cell(
					"Threads",
					<ScopeSelect
						value={value.scope}
						disabled={disabled}
						onChange={(scope) => change.send({ ...value, scope })}
					/>,
				)}
				{cell(
					"Highest permission",
					<LevelSelect
						value={value.level}
						disabled={disabled || value.scope === "view"}
						onChange={change.pick}
					/>,
				)}
				{cell(
					"Projects",
					<ProjectsPicker
						value={value.projects}
						list={list}
						disabled={disabled}
						onChange={(projects) => change.send({ ...value, projects })}
					/>,
				)}
			</div>
			{change.confirm}
		</div>
	);
}

/** The same limits as rows, on the app's own page. */
export function LimitRows({
	name,
	value,
	onChange,
	list,
	disabled,
}: LimitsProps) {
	const change = useLimitChange(name, value, onChange);
	return (
		<>
			<SettingRow label="Threads" testId="app-limit-threads">
				<ScopeSelect
					value={value.scope}
					disabled={disabled}
					onChange={(scope) => change.send({ ...value, scope })}
				/>
			</SettingRow>
			<SettingRow
				label="Highest permission"
				testId="app-limit-level"
				description={
					<>
						{value.scope === "view"
							? "Not used while it can only read."
							: ACCESS_LEVEL_LINE[value.level]}
					</>
				}
			>
				<LevelSelect
					value={value.level}
					disabled={disabled || value.scope === "view"}
					onChange={change.pick}
				/>
			</SettingRow>
			<SettingRow label="Projects" testId="app-limit-projects">
				{/* Its chevron lines up with the selects above. */}
				<span className="-mr-2 inline-flex min-w-0">
					<ProjectsPicker
						value={value.projects}
						list={list}
						disabled={disabled}
						onChange={(projects) => change.send({ ...value, projects })}
					/>
				</span>
			</SettingRow>
			{change.confirm}
		</>
	);
}
