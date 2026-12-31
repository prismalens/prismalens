// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ProjectScript } from "@prismalens/wire";
import { useState } from "react";
import { Surface } from "@/components/kit/Surface";
import { TerminalSign } from "@/components/kit/signs";
import { Arrive } from "@/components/shared/Stay";
import { lazyPart } from "@/lib/lazy";
import type { TerminalStore } from "@/lib/terminal/store";
import type { DetailsCtx } from "../panel/details.actions";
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
	/** The thread's details, which a script's menu acts on. */
	ctx: DetailsCtx;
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
							icon={TerminalSign}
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
	ctx,
	threadId,
	owner,
	terminal,
	script: s,
	onEdit,
	onRemove,
}: Pick<ScriptRowsProps, "ctx" | "threadId" | "owner"> & {
	terminal: TerminalStore;
	script: StoredScript;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const run = useScript(terminal, threadId, s);
	return (
		<Surface
			id="thread.script"
			ctx={{
				...ctx,
				script: {
					command: s.command,
					press: run.press,
					stop: run.stop,
					edit: onEdit,
					remove: onRemove,
				},
				facts: {
					is: { script: true, scriptRunning: run.running, ownScript: owner },
				},
			}}
		>
			<div>
				<BoxRow
					id="script"
					part="script"
					is={run.running ? "running" : "idle"}
					icon={TerminalSign}
					label={s.name}
					hint={s.command}
					onOpen={owner ? onEdit : undefined}
					act={<ScriptPlay name={s.name} run={run} className="mr-1" />}
				/>
			</div>
		</Surface>
	);
}
