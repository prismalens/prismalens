// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	PROJECT_SCRIPT_COMMAND_MAX,
	PROJECT_SCRIPT_NAME_MAX,
	runnableCommand,
	type ScriptMoment,
} from "@prismalens/wire";
import { type ReactNode, useId, useState } from "react";
import { Read } from "@/components/kit/Read";
import { FormDialog } from "@/components/shared/FormDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useEditProjectScript } from "@/lib/api/hooks/use-project-scripts";
import { useProjectSettings } from "@/lib/api/hooks/use-project-settings-orpc";
import { useRead } from "@/lib/api/read";
import {
	MOMENT_WORD,
	memberName,
	type StoredScript,
} from "@/lib/script-moments";

const commandError = (command: string) =>
	command.length > PROJECT_SCRIPT_COMMAND_MAX
		? `At most ${PROJECT_SCRIPT_COMMAND_MAX} characters`
		: runnableCommand(command)
			? undefined
			: "One line, no control characters";

/** What is wrong with a script's fields, by field; empty when it can be saved. */
export function scriptErrors(
	name: string,
	command: string,
	windows = "",
): { name?: string; command?: string; windows?: string } {
	const main = command.trim() ? commandError(command) : "Type a command";
	const other = windows.trim() ? commandError(windows) : undefined;
	return {
		...(!name.trim()
			? { name: "Name it" }
			: name.trim().length > PROJECT_SCRIPT_NAME_MAX
				? { name: `At most ${PROJECT_SCRIPT_NAME_MAX} characters` }
				: {}),
		...(main ? { command: main } : {}),
		...(other ? { windows: other } : {}),
	};
}

const MOMENTS = Object.entries(MOMENT_WORD) as [ScriptMoment, string][];
/** The select's value for a script that names no repository. */
const EVERY = "every";

/** Add or edit one of a project's scripts: what runs, where, and what sets it off besides a press. */
export function ScriptDialog({
	projectId,
	script,
	onClose,
}: {
	projectId: string;
	/** The saved script to edit; absent adds one. */
	script?: StoredScript;
	onClose: () => void;
}) {
	const [name, setName] = useState(script?.name ?? "");
	const [command, setCommand] = useState(script?.command ?? "");
	const [windows, setWindows] = useState(script?.windows ?? "");
	const [memberId, setMemberId] = useState(script?.folder?.memberId ?? EVERY);
	const [path, setPath] = useState(script?.folder?.path ?? "");
	const [moments, setMoments] = useState<readonly ScriptMoment[]>(
		script?.moments ?? [],
	);
	const [tried, setTried] = useState(false);
	const id = useId();
	const read = useRead("Repositories", useProjectSettings(projectId));
	const members =
		read.status === "ready"
			? read.data.members.filter((m) => !m.ignored || m.id === memberId)
			: [];
	const several = members.some((m) => m.relative !== "");
	const save = useEditProjectScript(projectId);
	const errors = tried ? scriptErrors(name, command, windows) : {};
	const submit = () => {
		setTried(true);
		if (Object.keys(scriptErrors(name, command, windows)).length) return false;
		const folder = {
			...(memberId === EVERY ? {} : { memberId }),
			...(path.trim() ? { path: path.trim() } : {}),
		};
		const value = {
			name: name.trim(),
			command,
			...(windows.trim() ? { windows } : {}),
			...(Object.keys(folder).length ? { folder } : {}),
			...(moments.length ? { moments: [...moments] } : {}),
		};
		return save.mutateAsync(
			script
				? { op: "update", scriptId: script.id, ...value }
				: { op: "add", ...value },
		);
	};
	return (
		<FormDialog
			open
			onOpenChange={(o) => !o && onClose()}
			title={script ? "Edit script" : "Add script"}
			submitLabel="Save"
			onSubmit={submit}
			dirty={
				name !== (script?.name ?? "") ||
				command !== (script?.command ?? "") ||
				windows !== (script?.windows ?? "") ||
				memberId !== (script?.folder?.memberId ?? EVERY) ||
				path !== (script?.folder?.path ?? "") ||
				moments.join() !== (script?.moments ?? []).join()
			}
			testId="script-dialog"
			submitTestId="script-save"
		>
			<Field id="script-name" label="Name" error={errors.name}>
				<Input
					id="script-name"
					value={name}
					onChange={(e) => setName(e.target.value)}
					aria-invalid={!!errors.name}
					data-testid="script-name"
				/>
			</Field>
			<Field id="script-command" label="Command" error={errors.command}>
				<Input
					id="script-command"
					value={command}
					onChange={(e) => setCommand(e.target.value)}
					aria-invalid={!!errors.command}
					className="font-mono"
					data-testid="script-command"
				/>
			</Field>
			<Field id="script-windows" label="On Windows" error={errors.windows}>
				<Input
					id="script-windows"
					value={windows}
					placeholder="The same command"
					onChange={(e) => setWindows(e.target.value)}
					aria-invalid={!!errors.windows}
					className="font-mono"
					data-testid="script-windows"
				/>
			</Field>
			<Field id="script-folder" label="Folder">
				<span className="flex items-center gap-2">
					<Read
						read={read}
						failed="Could not load its repositories."
						empty={null}
						loading={null}
					>
						{() =>
							several && (
								<Select value={memberId} onValueChange={setMemberId}>
									<SelectTrigger
										aria-label="Repository"
										className="max-w-1/2 shrink-0"
										data-testid="script-repository"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value={EVERY}>Every repository</SelectItem>
										{members.map((m) => (
											<SelectItem key={m.id} value={m.id}>
												{memberName(m)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							)
						}
					</Read>
					<Input
						id="script-folder"
						value={path}
						placeholder={several ? "Its own folder" : "The project's folder"}
						onChange={(e) => setPath(e.target.value)}
						className="min-w-0 flex-1 font-mono"
						data-testid="script-folder"
					/>
				</span>
			</Field>
			<fieldset className="flex flex-col gap-1 text-meta text-text-2">
				<legend className="mb-1 font-medium text-body">Runs by itself</legend>
				{MOMENTS.map(([moment, word]) => (
					<span key={moment} className="flex min-h-7 items-center gap-2">
						<Checkbox
							id={`${id}-${moment}`}
							checked={moments.includes(moment)}
							onCheckedChange={(on) =>
								setMoments(
									on === true
										? [...moments, moment]
										: moments.filter((m) => m !== moment),
								)
							}
							data-testid={`script-${moment}`}
						/>
						<Label
							htmlFor={`${id}-${moment}`}
							className="text-body text-text-1"
						>
							{word}
						</Label>
					</span>
				))}
			</fieldset>
		</FormDialog>
	);
}

function Field({
	id,
	label,
	error,
	children,
}: {
	id: string;
	label: string;
	error?: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1 text-meta text-text-2">
			<Label htmlFor={id}>{label}</Label>
			{children}
			{error && (
				<span className="text-danger" data-testid={`${id}-error`}>
					{error}
				</span>
			)}
		</div>
	);
}
