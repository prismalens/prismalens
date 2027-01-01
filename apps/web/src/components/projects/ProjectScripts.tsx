// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isSavedCommand,
	type ProjectSettings,
	projectKindOf,
	type Repository,
} from "@prismalens/wire";
import { MoreHorizontal, Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ToolMark } from "@/components/icons/tool-marks";
import { ActionButton } from "@/components/kit/ActionButton";
import { Read } from "@/components/kit/Read";
import { Surface, SurfaceMore } from "@/components/kit/Surface";
import { CommandSign, PlaySign } from "@/components/kit/signs";
import { Text } from "@/components/kit/Text";
import { MutationError } from "@/components/shared/MutationError";
import { Press } from "@/components/shared/Press";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Arrive, Holds } from "@/components/shared/Stay";
import type { DetailsCtx } from "@/components/thread/panel/details.actions";
import { ScriptPlay, useScript } from "@/components/thread/ScriptPlay";
import { Button } from "@/components/ui/button";
import {
	useEditProjectScript,
	useProjectScripts,
} from "@/lib/api/hooks/use-project-scripts";
import {
	useProjectSettings,
	useUpdateProjectSettings,
} from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import { lazyPart } from "@/lib/lazy";
import {
	memberName,
	momentsOf,
	type StoredScript,
	storedScripts,
} from "@/lib/script-moments";
import { terminalStore, useTerminalState } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import { cn } from "@/lib/utils";
import { SMALL, WRAP } from "./ProjectParts";

const ScriptDialog = lazyPart(() =>
	import("@/components/thread/panel/ScriptDialog").then((m) => m.ScriptDialog),
);

const RemoveScript = lazyPart(() =>
	import("@/components/thread/panel/KindTab").then((m) => m.RemoveScript),
);

/** The script actions are the details box's; no thread is open on this page. */
const NO_THREAD = {
	branch: null,
	host: "github",
	ask: () => {},
	openPr: () => {},
	openFolder: () => {},
	openTerminal: () => {},
} satisfies Omit<DetailsCtx, "facts">;

const ROW =
	"relative flex min-h-14 items-center gap-3 py-1.5 pr-3 pl-3.5 after:pointer-events-none after:absolute after:inset-x-3 after:top-0 after:h-px after:bg-hairline";

/** A project's saved commands: each runs by a press, and by itself at the moments it names. */
export function ProjectScripts({ project: p }: { project: Repository }) {
	const scripts = useProjectScripts(p.id);
	const read = useRead("Scripts", scripts);
	const settings = useProjectSettings(p.id);
	return (
		<Read read={read} failed="Could not load its scripts." empty={null}>
			{(data) => (
				<ScriptList
					project={p}
					scripts={storedScripts(data.scripts)}
					settings={settings.data}
				/>
			)}
		</Read>
	);
}

export function ScriptList({
	project: p,
	scripts,
	settings,
}: {
	project: Repository;
	scripts: readonly StoredScript[];
	settings: ProjectSettings | undefined;
}) {
	const owner = !!settings?.canEdit;
	const [edit, setEdit] = useState<StoredScript | "new" | null>(null);
	const [remove, setRemove] = useState<StoredScript | null>(null);
	const change = useEditProjectScript(p.id);
	// Setup and Cleanup commands always run before these, so they have no place to change.
	const own = scripts.filter((s) => !isSavedCommand(s.id));
	const mover = (s: StoredScript, by: 1 | -1) => {
		const to = own.indexOf(s) + by;
		if (!owner || isSavedCommand(s.id) || !own[to]) return undefined;
		const { name, command, windows, folder, moments } = s;
		return () =>
			change.mutate({
				op: "update",
				scriptId: s.id,
				name,
				command,
				windows,
				folder,
				moments,
				to,
			});
	};
	const runs =
		useTerminalState((s) => s.hosts > 0) &&
		projectKindOf(p) !== "remote" &&
		!settings?.missing;
	const out = settings ? leftOut(settings) : [];
	if (
		!owner &&
		!scripts.length &&
		!out.some((o) => o.unreadable) &&
		!settings?.unreadableScripts?.length
	)
		return null;
	return (
		<SettingGroup
			panel
			title="Scripts"
			testId="project-scripts"
			actions={
				owner && (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => setEdit("new")}
						data-testid="project-add-script"
					>
						<Plus />
						Add script
					</Button>
				)
			}
		>
			<Holds>
				{scripts.map((s) => (
					<Arrive key={s.id} className="first:[&>div]:after:hidden">
						<ScriptRow
							project={p}
							script={s}
							folder={folderName(s, settings)}
							runs={runs}
							onEdit={owner ? () => setEdit(s) : undefined}
							onRemove={owner ? () => setRemove(s) : undefined}
							onUp={mover(s, -1)}
							onDown={mover(s, 1)}
						/>
					</Arrive>
				))}
				{settings &&
					out.map((o) => <LeftOut key={o.id} settings={settings} {...o} />)}
				{settings?.unreadableScripts?.map((name) => (
					<OutRow key={name} name={name} state={UNREADABLE} bad />
				))}
			</Holds>
			<MutationError error={change.error} />
			{edit && (
				<ScriptDialog
					projectId={p.id}
					{...(edit === "new" ? {} : { script: edit })}
					onClose={() => setEdit(null)}
				/>
			)}
			{remove && (
				<RemoveScript
					projectId={p.id}
					script={remove}
					onClose={() => setRemove(null)}
				/>
			)}
		</SettingGroup>
	);
}

/** Where it runs, when that is not simply the project. */
function folderName(s: StoredScript, settings: ProjectSettings | undefined) {
	const member = settings?.members.find((m) => m.id === s.folder?.memberId);
	return [member && memberName(member), s.folder?.path]
		.filter(Boolean)
		.join("/");
}

function ScriptRow({
	project: p,
	script: s,
	folder,
	runs,
	onEdit,
	onRemove,
	onUp,
	onDown,
}: {
	project: Repository;
	script: StoredScript;
	folder: string;
	runs: boolean;
	onEdit?: () => void;
	onRemove?: () => void;
	onUp?: () => void;
	onDown?: () => void;
}) {
	const run = useScript(terminalStore, `project:${p.id}`, s);
	const available = useTerminalAvailability()?.available;
	const can = runs && available && run.can ? run : undefined;
	const command = s.line ?? s.command;
	const ctx: DetailsCtx = {
		...NO_THREAD,
		script: {
			command,
			press: run.press,
			stop: run.stop,
			edit: () => onEdit?.(),
			remove: () => onRemove?.(),
			move: (by) => (by < 0 ? onUp : onDown)?.(),
		},
		facts: {
			is: {
				script: true,
				scriptRunnable: !!can,
				scriptRunning: !!can?.running,
				ownScript: !!onEdit,
				canUp: !!onUp,
				canDown: !!onDown,
			},
		},
	};
	const when = momentsOf(s);
	return (
		<Surface id="project.script" ctx={ctx}>
			<div
				className={cn(ROW, "hover:bg-row-hover")}
				data-testid="project-script"
			>
				<ToolMark command={command} className="mx-0.5" />
				<span className="flex min-w-0 flex-1 gap-x-3 gap-y-0.5 max-md:flex-col md:items-center">
					<span className="flex min-w-0 flex-col gap-0.5 md:flex-1">
						<span className={cn("text-body text-text-1", WRAP)}>{s.name}</span>
						<span className="flex min-w-0 items-center gap-x-1.5 text-meta text-text-3 max-md:flex-wrap">
							{when && (
								<span
									className="min-w-0 break-words text-text-2 md:shrink-0"
									data-testid="project-script-when"
								>
									{when}
								</span>
							)}
							{folder && <span className={cn("min-w-10", WRAP)}>{folder}</span>}
							<code className="flex min-w-10 font-mono">
								<Text
									overflow="truncate"
									className="max-md:whitespace-normal max-md:wrap-anywhere"
								>
									{command}
								</Text>
							</code>
						</span>
					</span>
					{s.inherited && (
						<span className="shrink-0 text-meta text-text-3">
							From Runs settings
						</span>
					)}
				</span>
				{can && (
					<span className="relative z-10 flex shrink-0 items-center justify-end gap-1 md:min-w-22">
						{can.running && <ScriptPlay name={s.name} run={can} />}
						<Button
							size="sm"
							variant="secondary"
							aria-label={`${can.running ? "Stop" : "Run"} ${s.name}`}
							onClick={can.running ? can.stop : can.press}
							data-testid={can.running ? "script-stop" : "script-play"}
						>
							{can.running ? <X /> : <PlaySign />}
							{can.running ? "Stop" : "Run"}
						</Button>
					</span>
				)}
				<SurfaceMore
					id="project.script"
					ctx={ctx}
					trigger={
						<Press
							aria-label={`${s.name} actions`}
							className={cn(SMALL, "w-7 text-text-3 touch:w-11")}
							data-testid="project-script-more"
						>
							<MoreHorizontal aria-hidden className="size-3.5" />
						</Press>
					}
				/>
			</div>
		</Surface>
	);
}

const UNREADABLE = "Can't be read, so it does not run";

/** The Setup or Teardown command this project does without: the app's, left out, or its own that can't be read. */
function leftOut({ override, app, unreadable }: ProjectSettings) {
	const has = (c: { posix?: string; windows?: string } | undefined) =>
		!!(c?.posix?.trim() || c?.windows?.trim());
	return (["setup", "teardown"] as const)
		.map((id) => ({
			id,
			name: id === "setup" ? "Setup" : "Cleanup",
			unreadable: !!unreadable?.includes(id),
			inApp: has(app[id]),
		}))
		.filter(
			(o) =>
				o.unreadable || (override[o.id] && !has(override[o.id]) && o.inApp),
		);
}

/** A script that does not run here, and why. */
function OutRow({
	name,
	state,
	bad,
	error,
	children,
}: {
	name: string;
	state: string;
	bad?: boolean;
	error?: Error | null;
	children?: ReactNode;
}) {
	return (
		<div
			className={cn(ROW, "first:after:hidden")}
			data-testid="project-script-out"
		>
			<CommandSign aria-hidden className="mx-0.5 size-4 shrink-0 text-text-3" />
			<span className="flex min-w-0 flex-1 gap-x-3 gap-y-0.5 max-md:flex-col md:items-center">
				<span className="flex min-w-0 flex-col gap-0.5 md:flex-1">
					<span className="break-words text-body text-text-3">{name}</span>
					<span
						className={cn("text-meta", bad ? "text-danger" : "text-text-3")}
					>
						{state}
					</span>
					<MutationError error={error ?? null} />
				</span>
				{!bad && (
					<span className="shrink-0 text-meta text-text-3">
						From Runs settings
					</span>
				)}
			</span>
			{children}
		</div>
	);
}

function LeftOut({
	settings: s,
	id,
	name,
	unreadable,
	inApp,
}: { settings: ProjectSettings } & ReturnType<typeof leftOut>[number]) {
	const update = useUpdateProjectSettings(s.id);
	const verb = inApp ? "Put back" : "Clear";
	return (
		<OutRow
			name={name}
			state={unreadable ? UNREADABLE : "Left out"}
			bad={unreadable}
			error={update.error}
		>
			{s.canEdit && (
				<ActionButton
					action="details.putBackScript"
					ctx={{
						...NO_THREAD,
						appScript: {
							id: `${s.id}:${id}`,
							putBack: () =>
								update.mutateAsync({
									id: s.id,
									revision: s.revision,
									reset: [id],
								}),
						},
						facts: {},
					}}
					size="sm"
					variant="secondary"
					aria-label={`${verb} ${name}`}
				>
					{verb}
				</ActionButton>
			)}
		</OutRow>
	);
}
