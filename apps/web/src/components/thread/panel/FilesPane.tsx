// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { type ReactNode, useEffect, useState } from "react";
import type { RunStep } from "@/components/run/run-steps";
import { Loading } from "@/components/shared/State";
import type { FileAt } from "@/lib/evidence-files";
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

export type OpenFile = (f: FileAt) => void;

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
	/** The file a step read; null when it names none in the clone. */
	stepFile: (s: RunStep) => FileAt | null;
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
						onPick={(f) => files.onOpen(f)}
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
