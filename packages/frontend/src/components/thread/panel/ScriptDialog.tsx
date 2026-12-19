// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	PROJECT_SCRIPT_COMMAND_MAX,
	PROJECT_SCRIPT_NAME_MAX,
	runnableCommand,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { FormDialog } from "@/components/shared/FormDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useEditProjectScript } from "@/lib/api/hooks/use-project-scripts";

/** What is wrong with a script's fields, by field; empty when it can be saved. */
export function scriptErrors(
	name: string,
	command: string,
): { name?: string; command?: string } {
	const n = name.trim();
	return {
		...(!n
			? { name: "Name it" }
			: n.length > PROJECT_SCRIPT_NAME_MAX
				? { name: `At most ${PROJECT_SCRIPT_NAME_MAX} characters` }
				: {}),
		...(!command.trim()
			? { command: "Type a command" }
			: command.length > PROJECT_SCRIPT_COMMAND_MAX
				? { command: `At most ${PROJECT_SCRIPT_COMMAND_MAX} characters` }
				: !runnableCommand(command)
					? { command: "One line, no control characters" }
					: {}),
	};
}

/**
 * Add or edit one of a project's stored scripts (#1176). It is staged in a terminal and
 * run by the user's Enter, so the dialog asks for nothing about when it runs.
 */
export function ScriptDialog({
	projectId,
	script,
	onClose,
}: {
	projectId: string;
	/** The stored script to edit; absent adds one. */
	script?: { id: string; name: string; command: string };
	onClose: () => void;
}) {
	const [name, setName] = useState(script?.name ?? "");
	const [command, setCommand] = useState(script?.command ?? "");
	const [tried, setTried] = useState(false);
	const save = useEditProjectScript(projectId);
	const errors = tried ? scriptErrors(name, command) : {};
	const submit = () => {
		setTried(true);
		const e = scriptErrors(name, command);
		if (e.name || e.command) return false;
		return save.mutateAsync(
			script
				? { op: "update", scriptId: script.id, name: name.trim(), command }
				: { op: "add", name: name.trim(), command },
		);
	};
	return (
		<FormDialog
			open
			onOpenChange={(o) => !o && onClose()}
			title={script ? "Edit script" : "Add script"}
			description={
				<>
					It goes to the terminal; you press Enter to run it. Worktree setup is
					in the{" "}
					<Link
						to="/settings"
						search={{ tab: "runs" }}
						className="text-accent hover:underline"
					>
						Runs settings
					</Link>
					.
				</>
			}
			submitLabel="Save"
			onSubmit={submit}
			dirty={
				name !== (script?.name ?? "") || command !== (script?.command ?? "")
			}
			testId="script-dialog"
			submitTestId="script-save"
		>
			<div className="flex flex-col gap-1 text-meta text-text-2">
				<Label htmlFor="script-name">Name</Label>
				<Input
					id="script-name"
					value={name}
					onChange={(e) => setName(e.target.value)}
					aria-invalid={!!errors.name}
					data-testid="script-name"
				/>
				{errors.name && (
					<span className="text-danger" data-testid="script-name-error">
						{errors.name}
					</span>
				)}
			</div>
			<div className="flex flex-col gap-1 text-meta text-text-2">
				<Label htmlFor="script-command">Command</Label>
				<Input
					id="script-command"
					value={command}
					onChange={(e) => setCommand(e.target.value)}
					aria-invalid={!!errors.command}
					data-testid="script-command"
				/>
				{errors.command && (
					<span className="text-danger" data-testid="script-command-error">
						{errors.command}
					</span>
				)}
			</div>
		</FormDialog>
	);
}
