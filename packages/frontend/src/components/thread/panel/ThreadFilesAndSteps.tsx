// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { type ReactNode, useEffect, useState } from "react";
import {
	filterSteps,
	type RunStep,
	type StepFilter,
} from "@/components/run/run-steps";
import { Loading } from "@/components/shared/State";
import type { FileAt } from "@/lib/evidence-files";
import { formatClockSeconds } from "@/lib/format-time";
import { lazyPart } from "@/lib/lazy";
import type { TouchedFile } from "@/lib/run-panel";
import { cn } from "@/lib/utils";

const RunFileTree = lazyPart(
	() => import("@/components/run/RunFileTree").then((m) => m.RunFileTree),
	<Loading />,
);
const EvidenceFileView = lazyPart(
	() =>
		import("@/components/run/EvidenceFileView").then((m) => m.EvidenceFileView),
	<Loading />,
);

/** Opens a cited file; `origin` is the id of the control that opened it, which gets focus back. */
export type OpenFile = (f: FileAt, origin: string) => void;

/** What the Files tab needs to open a file the run read, and the one open now. */
export interface EvidenceFiles {
	runId: string;
	workspace: RunWorkspace | null | undefined;
	/** Files shown in the Touched tree. */
	touched: TouchedFile[];
	viewing: FileAt | null;
	onOpen: OpenFile;
	onClose: () => void;
	backLabel: string;
	reads: number[];
	codeHost: string | null;
	/** The file a Steps row opens; null when the step names none in the clone. */
	stepFile: (s: RunStep) => FileAt | null;
}

const FILTERS: { id: StepFilter; label: string }[] = [
	{ id: "all", label: "All" },
	{ id: "command", label: "Commands" },
	{ id: "file", label: "Files" },
	{ id: "failed", label: "Failed" },
];

export function ChangesToggle({
	on,
	onClick,
	testId,
	children,
}: {
	on: boolean;
	onClick: () => void;
	testId: string;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			aria-pressed={on}
			onClick={onClick}
			className={cn(
				"h-6 rounded-[4px] px-2 text-meta transition-colors duration-(--dur-instant)",
				on ? "bg-surface-3 text-text-1" : "text-text-2 hover:text-text-1",
			)}
			data-testid={testId}
		>
			{children}
		</button>
	);
}

/** The run's steps, filtered and timestamped; a failed one is a click from its step. */
export function StepsList({
	steps,
	files,
	onJump,
}: {
	steps: RunStep[];
	files: Pick<EvidenceFiles, "stepFile" | "onOpen">;
	onJump: (n: number) => void;
}) {
	const [filter, setFilter] = useState<StepFilter>("all");
	const shown = filterSteps(steps, filter);
	return (
		<div className="flex flex-col" data-testid="run-details-steps">
			<fieldset
				aria-label="Show"
				className="m-0 flex min-w-0 shrink-0 gap-1 border-0 px-1 pt-0.5 pb-0"
			>
				{FILTERS.map((f) => (
					<ChangesToggle
						key={f.id}
						on={f.id === filter}
						onClick={() => setFilter(f.id)}
						testId={`steps-filter-${f.id}`}
					>
						{f.label}
					</ChangesToggle>
				))}
			</fieldset>
			<ol className="m-0 list-none px-1 pt-2">
				{shown.length === 0 && (
					<li className="px-2 py-1.5 text-text-2">No steps match.</li>
				)}
				{shown.map((s) => {
					const file = files.stepFile(s);
					const id = `steps-row-${s.n}`;
					return (
						<li key={s.callId}>
							<button
								type="button"
								id={id}
								// A step that read a file in the clone opens it; any other jumps to the step.
								onClick={() => (file ? files.onOpen(file, id) : onJump(s.n))}
								className="flex w-full items-baseline gap-2.5 rounded-control px-2 py-1.5 text-left transition-colors duration-(--dur-instant) hover:bg-surface-3"
								data-testid="steps-row"
								data-step={s.n}
							>
								<span className="w-11 shrink-0 text-meta text-text-3">
									Step {s.n}
								</span>
								<span className="flex min-w-0 flex-1 flex-col">
									<span
										className={cn(
											"truncate",
											s.ok === false ? "text-danger" : "text-text-1",
										)}
									>
										{s.title}
									</span>
									{s.title !== s.command && (
										<span className="truncate font-mono text-mono text-text-3">
											{s.command}
										</span>
									)}
								</span>
								<span className="shrink-0 text-meta text-text-3 tabular-nums">
									{formatClockSeconds(s.at)}
								</span>
							</button>
						</li>
					);
				})}
			</ol>
		</div>
	);
}

/**
 * The Files tab (#973): the tree beside the open file when the panel is wide
 * enough, else the tree, and the file in its place with Back.
 */
export function FilesPane({
	children,
	files,
	onJump,
}: {
	children?: ReactNode;
	files: EvidenceFiles;
	onJump: (n: number) => void;
}) {
	const [mode, setMode] = useState<"touched" | "all">("touched");
	const { viewing, workspace } = files;
	const [restore, setRestore] = useState<FileAt | null>(null);
	useEffect(() => {
		if (children && viewing) setRestore(viewing);
	}, [children, viewing]);
	if (children) return children;
	return (
		<div className="flex min-h-0 flex-1 @container">
			<div
				id="run-files-tree"
				tabIndex={-1}
				className={cn(
					"min-h-0 flex-col outline-none @2xl:flex @2xl:w-60 @2xl:shrink-0 @2xl:shadow-[1px_0_0_var(--hairline)]",
					viewing ? "hidden" : "flex flex-1",
				)}
			>
				<fieldset
					aria-label="Show"
					className="m-0 flex shrink-0 gap-1 border-0 px-3 pt-2.5 pb-1.5"
				>
					{(["touched", "all"] as const).map((m) => (
						<button
							key={m}
							type="button"
							aria-pressed={mode === m}
							onClick={() => {
								setRestore(null);
								setMode(m);
							}}
							className={cn(
								"h-6 rounded-[4px] px-2 text-meta transition-colors duration-(--dur-instant)",
								mode === m
									? "bg-surface-3 text-text-1"
									: "text-text-2 hover:text-text-1",
							)}
							data-testid={`files-mode-${m}`}
						>
							{m === "touched" ? "Touched" : "All files"}
						</button>
					))}
				</fieldset>
				{!workspace || workspace.repos.length === 0 ? (
					<p className="px-3 text-text-2">This run read no repository.</p>
				) : mode === "touched" && files.touched.length === 0 && !restore ? (
					<p className="px-3 text-text-2" data-testid="files-none">
						This run read no files. All files shows the code it was given.
					</p>
				) : (
					<RunFileTree
						key={mode}
						mode={mode}
						runId={files.runId}
						workspace={workspace}
						touched={files.touched}
						selected={viewing}
						restore={restore}
						onPick={(f) => files.onOpen(f, "run-files-tree")}
					/>
				)}
			</div>
			{viewing ? (
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					<EvidenceFileView
						key={`${viewing.sha}:${viewing.path}`}
						runId={files.runId}
						file={viewing}
						onBack={files.onClose}
						backLabel={files.backLabel}
						reads={files.reads}
						onJump={onJump}
						codeHost={files.codeHost}
					/>
				</div>
			) : (
				<p className="hidden flex-1 px-4 pt-4 text-text-2 @2xl:block">
					Pick a file to read it at the commit this run recorded.
				</p>
			)}
		</div>
	);
}
