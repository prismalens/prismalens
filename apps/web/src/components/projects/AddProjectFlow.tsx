// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { useAddRepositorySource } from "@/lib/api/hooks/use-repositories-orpc";
import { getErrorMessage } from "@/lib/get-error-message";
import { AddProjectDialog } from "./AddProjectDialog";
import type { ImportDone } from "./ImportProjects";

/** The Add project dialog with its mutation: the caller learns the new project's id and decides where to go. */
export function AddProjectFlow({
	onOpenChange,
	onAdded,
	onImported,
	initialPath,
	initialError = null,
	from,
}: {
	/** The way of adding it opens at. */
	from?: string;
	onOpenChange: (open: boolean) => void;
	onAdded: (repositoryId: string) => void;
	/** Offers "Your agents" and hands back where an import ended (#1239). */
	onImported?: (done: ImportDone) => void;
	/** A desktop pick that Add refused: its path and why, shown again here. */
	initialPath?: string;
	initialError?: string | null;
}) {
	const add = useAddRepositorySource();
	const [error, setError] = useState<string | null>(initialError);
	return (
		<AddProjectDialog
			open
			onOpenChange={(o) => {
				setError(null);
				onOpenChange(o);
			}}
			onChoose={(source) => {
				setError(null);
				return add.mutateAsync({ source }).then(
					(repo) => onAdded(repo.id),
					(err) => {
						setError(getErrorMessage(err));
						throw err;
					},
				);
			}}
			pending={add.isPending}
			error={error}
			onImported={onImported}
			initialPath={initialPath}
			from={from}
		/>
	);
}
