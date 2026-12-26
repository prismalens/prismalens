// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isSavedCommand,
	type ProjectScript,
	type ThreadContext,
} from "@prismalens/contracts";
import { Link } from "@tanstack/react-router";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Confirm } from "@/components/shared/Confirm";
import { Hint } from "@/components/shared/Hint";
import { Empty, Loading } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { useEditProjectScript } from "@/lib/api/hooks/use-project-scripts";
import { lazyPart } from "@/lib/lazy";
import { type StoredScript, storedScripts } from "@/lib/script-moments";
import { terminalStore, useTerminalState } from "@/lib/terminal/store";
import { useTerminalAvailability } from "@/lib/terminal/use-terminal-availability";
import { ScriptPlay, useScript } from "../ScriptPlay";
import { PanelSection } from "./ThreadSections";

const ScriptDialog = lazyPart(
	() => import("./ScriptDialog").then((m) => m.ScriptDialog),
	<Loading rows={2} />,
);

function IconButton({
	label,
	onClick,
	testId,
	children,
}: {
	label: string;
	onClick: () => void;
	testId: string;
	children: ReactNode;
}) {
	return (
		<Hint label={label}>
			<button
				type="button"
				aria-label={label}
				onClick={onClick}
				className="flex size-6 shrink-0 items-center justify-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1"
				data-testid={testId}
			>
				{children}
			</button>
		</Hint>
	);
}

/** The thread's project and its scripts. */
export function KindTab({
	context,
}: {
	context: Extract<ThreadContext, { kind: "project" }>;
}) {
	const { project, scripts } = context;
	const owner = !!context.machine.isOwner;
	const hasTerminal = useTerminalState((s) => s.hosts > 0);
	const [dialog, setDialog] = useState<{ script?: StoredScript } | null>(null);
	const [removing, setRemoving] = useState<StoredScript | null>(null);
	return (
		<div className="flex flex-col gap-4" data-testid="kind-tab-project">
			<PanelSection id="project" title={project.name}>
				<p className="m-0 px-2 text-meta">
					<Link
						to="/projects/$id"
						params={{ id: project.id }}
						className="text-accent hover:underline"
					>
						Project settings
					</Link>
				</p>
			</PanelSection>
			<PanelSection
				id="scripts"
				title="Scripts"
				aside={
					owner && (
						<Button
							variant="text"
							size="xs"
							onClick={() => setDialog({})}
							data-testid="script-add"
						>
							<Plus aria-hidden className="size-3" />
							Add script
						</Button>
					)
				}
			>
				{scripts.length === 0 ? (
					<Empty text="No scripts yet" className="px-2" />
				) : (
					<ul className="m-0 flex list-none flex-col gap-0.5 p-0 px-2">
						{scripts.map((s) => {
							const [stored] = storedScripts([s]);
							return (
								<li
									key={s.id ?? `${s.runner}:${s.name}`}
									className="flex min-w-0 items-center gap-1 text-meta"
									data-testid="script-row"
									data-runner={s.runner}
								>
									<Hint label={s.name}>
										<code className="min-w-0 flex-1 truncate font-mono text-mono text-text-1">
											{s.command}
										</code>
									</Hint>
									{hasTerminal && (
										<PlayWhereAllowed threadId={context.threadId} script={s} />
									)}
									{owner && stored && (
										<>
											<IconButton
												label={`Edit ${s.name}`}
												onClick={() => setDialog({ script: stored })}
												testId="script-edit"
											>
												<Pencil aria-hidden className="size-3.5" />
											</IconButton>
											<IconButton
												label={`Remove ${s.name}`}
												onClick={() => setRemoving(stored)}
												testId="script-remove-open"
											>
												<Trash2 aria-hidden className="size-3.5" />
											</IconButton>
										</>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</PanelSection>
			{dialog && (
				<ScriptDialog
					projectId={project.id}
					{...(dialog.script ? { script: dialog.script } : {})}
					onClose={() => setDialog(null)}
				/>
			)}
			{removing && (
				<RemoveScript
					projectId={project.id}
					script={removing}
					onClose={() => setRemoving(null)}
				/>
			)}
		</div>
	);
}

/** Asks the API only where a terminal panel exists, so a page with none makes no request. */
function PlayWhereAllowed({
	threadId,
	script,
}: {
	threadId: string;
	script: ProjectScript;
}) {
	const run = useScript(terminalStore, threadId, script);
	return useTerminalAvailability()?.available && run.can ? (
		<ScriptPlay name={script.name} run={run} />
	) : null;
}

/** Confirms a stored script's removal; mounted only while asking. */
export function RemoveScript({
	projectId,
	script,
	onClose,
}: {
	projectId: string;
	script: StoredScript;
	onClose: () => void;
}) {
	const edit = useEditProjectScript(projectId);
	return (
		<Confirm
			open
			onOpenChange={(o) => !o && onClose()}
			title={`Remove ${script.name}?`}
			description={
				isSavedCommand(script.id)
					? "New threads here do without it. Settings keeps its own."
					: script.moments?.length
						? "It no longer runs in this project."
						: "The project stops listing it. Nothing else changes."
			}
			confirmLabel="Remove"
			onConfirm={() => edit.mutateAsync({ op: "remove", scriptId: script.id })}
			testId="script-remove"
		/>
	);
}
