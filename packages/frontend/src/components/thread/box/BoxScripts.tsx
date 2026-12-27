// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScript } from "@prismalens/contracts";
import {
	CircleStop,
	Copy,
	MessageSquarePlus,
	Pencil,
	Play,
	SquareTerminal,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { ContextMenu } from "@/components/kit/Menu";
import { Arrive } from "@/components/shared/Stay";
import { copyText } from "@/lib/clipboard";
import { compose } from "@/lib/compose";
import { lazyPart } from "@/lib/lazy";
import type { TerminalStore } from "@/lib/terminal/store";
import { ScriptPlay, useScript } from "../ScriptPlay";
import { BoxRow } from "./BoxRow";

const ScriptDialog = lazyPart(() =>
	import("../panel/ScriptDialog").then((m) => m.ScriptDialog),
);
const RemoveScript = lazyPart(() =>
	import("../panel/KindTab").then((m) => m.RemoveScript),
);

export type StoredScript = ProjectScript & { id: string };
/** The project's own; the ones its folder declares stay in the panel's list. */
export const storedScripts = (all: readonly ProjectScript[]) =>
	all.filter((s): s is StoredScript => !!s.id);

export interface ScriptRowsProps {
	threadId: string;
	projectId: string;
	scripts: readonly StoredScript[];
	/** This person may change the project's scripts. */
	owner: boolean;
	/** Null where this device opens no terminal: a script is then only read. */
	terminal: TerminalStore | null;
	adding: boolean;
	onAdded: () => void;
}

/** The project's own commands, each one press from running in this thread's folder. */
export function ScriptRows({ adding, onAdded, ...p }: ScriptRowsProps) {
	const [edit, setEdit] = useState<StoredScript | null>(null);
	const [remove, setRemove] = useState<StoredScript | null>(null);
	return (
		<>
			{p.scripts.map((s) => (
				<Arrive key={s.id}>
					{p.terminal ? (
						<Runnable
							{...p}
							terminal={p.terminal}
							script={s}
							onEdit={() => setEdit(s)}
							onRemove={() => setRemove(s)}
						/>
					) : (
						<BoxRow
							id="script"
							part="script"
							is="read"
							icon={SquareTerminal}
							label={s.name}
							hint={s.command}
						/>
					)}
				</Arrive>
			))}
			{(adding || edit) && (
				<ScriptDialog
					projectId={p.projectId}
					{...(edit ? { script: edit } : {})}
					onClose={() => {
						setEdit(null);
						onAdded();
					}}
				/>
			)}
			{remove && (
				<RemoveScript
					projectId={p.projectId}
					script={remove}
					onClose={() => setRemove(null)}
				/>
			)}
		</>
	);
}

function Runnable({
	threadId,
	owner,
	terminal,
	script: s,
	onEdit,
	onRemove,
}: Pick<ScriptRowsProps, "threadId" | "owner"> & {
	terminal: TerminalStore;
	script: StoredScript;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const run = useScript(terminal, threadId, s);
	return (
		<ContextMenu
			label={`${s.name} actions`}
			entries={[
				run.running
					? {
							id: "script-open",
							label: "Open its terminal",
							icon: SquareTerminal,
							onSelect: run.press,
						}
					: {
							id: "script-run",
							label: "Run",
							icon: Play,
							onSelect: run.press,
						},
				...(run.running
					? [
							{
								id: "script-stop",
								label: "Stop",
								icon: CircleStop,
								onSelect: run.stop,
							},
						]
					: []),
				{ id: "sep-script", separator: true },
				{
					id: "script-message",
					label: "Add to message",
					icon: MessageSquarePlus,
					onSelect: () => compose(s.command),
				},
				{
					id: "script-copy",
					label: "Copy command",
					icon: Copy,
					onSelect: () => void copyText(s.command),
				},
				...(owner
					? [
							{ id: "sep-own", separator: true } as const,
							{
								id: "script-edit",
								label: "Edit…",
								icon: Pencil,
								onSelect: onEdit,
							},
							{
								id: "script-remove",
								label: "Remove…",
								icon: Trash2,
								onSelect: onRemove,
							},
						]
					: []),
			]}
		>
			<div>
				<BoxRow
					id="script"
					part="script"
					is={run.running ? "running" : "idle"}
					icon={SquareTerminal}
					label={s.name}
					hint={s.command}
					onOpen={owner ? onEdit : undefined}
					act={<ScriptPlay name={s.name} run={run} className="mr-1" />}
				/>
			</div>
		</ContextMenu>
	);
}
