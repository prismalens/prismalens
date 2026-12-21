// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FolderX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocateProject } from "@/lib/api/hooks/use-project-settings-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { BrowseButton } from "./AddProjectDialog";

/** In place of the message box while the project's folder is not on disk: find it, or remove the project. */
export function ProjectGone({
	id,
	path,
	canLocate,
	onRemove,
}: {
	id: string;
	path: string;
	canLocate: boolean;
	onRemove: () => void;
}) {
	const locate = useLocateProject();
	return (
		<section
			aria-label="Folder is gone"
			className="grid gap-2 rounded-pool bg-surface-2 px-3.5 py-3 text-body"
			data-testid="project-gone"
		>
			<h2 className="flex items-center gap-2 text-heading text-text-1">
				<FolderX className="size-4 shrink-0 text-warn" aria-hidden />
				Folder is gone
			</h2>
			<p className="text-text-2 wrap-anywhere">
				Nothing is at {path}. If it moved, show where it is now: its threads and
				settings stay.
				{!canLocate && " Only the owner can do that."}
			</p>
			<div className="flex flex-wrap items-center gap-2">
				{canLocate && (
					<BrowseButton
						folderOnly
						label={locate.isPending ? "Looking" : "Locate"}
						disabled={locate.isPending}
						pending={locate.isPending}
						error={locate.error ? getErrorMessage(locate.error) : null}
						onPick={(to) => {
							locate.reset();
							return locate.mutateAsync({ id, path: to });
						}}
						testId="project-locate"
					/>
				)}
				<Button
					variant="text"
					onClick={onRemove}
					data-testid="project-gone-remove"
				>
					Remove project
				</Button>
			</div>
		</section>
	);
}
