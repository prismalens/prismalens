// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { type ReactNode, useState } from "react";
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

/** Opens a cited file; `origin` is the id of the control that opened it, which gets focus back. */
export type OpenFile = (f: FileAt, origin: string) => void;

/** What the Files tab needs to open a file the run read, from its tree. */
export interface EvidenceFiles {
	runId: string;
	workspace: RunWorkspace | null | undefined;
	/** Files shown in the Touched tree. */
	touched: TouchedFile[];
	onOpen: OpenFile;
	/** The file a step opens; null when it names none in the clone. */
	stepFile: (s: RunStep) => FileAt | null;
}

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

/** The Files tab (#973): the workspace as a tree. A file opens in a tab of its own, so the tree stays. */
export function FilesPane({
	files,
	back = null,
}: {
	files: EvidenceFiles;
	/** The file a person came back from: its row takes focus. */
	back?: FileAt | null;
}) {
	// A thread that touched nothing opens on every file. What the person sees when they first act
	// stays, so a run's first file never swaps the tree under them.
	const [picked, setPicked] = useState<"touched" | "all" | null>(null);
	const mode = picked ?? (files.touched.length ? "touched" : "all");
	const hold = () => {
		if (!picked) setPicked(mode);
	};
	const [last, setLast] = useState<FileAt | null>(null);
	const [done, setDone] = useState<FileAt | null>(null);
	const { workspace } = files;
	return (
		<div
			id="run-files-tree"
			tabIndex={-1}
			onPointerDownCapture={hold}
			onKeyDownCapture={hold}
			className="flex min-h-0 flex-1 flex-col outline-none"
		>
			<fieldset
				aria-label="Show"
				className="m-0 flex shrink-0 gap-1 border-0 px-3 pt-2.5 pb-1.5"
			>
				{(["touched", "all"] as const).map((m) => (
					<ChangesToggle
						key={m}
						on={mode === m}
						onClick={() => {
							setLast(null);
							setDone(back);
							setPicked(m);
						}}
						testId={`files-mode-${m}`}
					>
						{m === "touched" ? "Touched" : "All files"}
					</ChangesToggle>
				))}
			</fieldset>
			{!workspace || workspace.repos.length === 0 ? (
				<p className="px-3 text-text-2">This run read no repository.</p>
			) : mode === "touched" &&
				files.touched.length === 0 &&
				(!back || back === done) ? (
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
					selected={last}
					restore={back === done ? null : back}
					onPick={(f) => {
						setLast(f);
						files.onOpen(f, "run-files-tree");
					}}
				/>
			)}
		</div>
	);
}
