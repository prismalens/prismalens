// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Confirm } from "@/components/shared/Confirm";
import {
	useDeleteRepository,
	useProjectRemoval,
} from "@/lib/api/hooks/use-repositories-orpc";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Remove hides the project with its threads and schedules; adding its folder again brings them back. */
export function RemoveProject({
	id,
	name,
	open,
	onOpenChange,
	onRemoved,
}: {
	id: string;
	name: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onRemoved?: () => void;
}) {
	const preview = useProjectRemoval(id, open);
	const remove = useDeleteRepository();
	const p = preview.data;
	const running = p?.running ?? 0;
	return (
		<Confirm
			open={open}
			onOpenChange={onOpenChange}
			title={`Remove ${name}?`}
			tone={running ? "danger" : "plain"}
			confirmLabel={running ? `Stop and remove` : "Remove"}
			isLoading={preview.isLoading}
			error={preview.error}
			testId="remove-project"
			description={
				<ul>
					{running > 0 && (
						<li data-testid="remove-project-running">
							{count(running, "running thread")}{" "}
							{running === 1 ? "stops" : "stop"} first.
						</li>
					)}
					{p && (
						<li>
							{count(p.threads, "thread")} and {count(p.schedules, "schedule")}{" "}
							are hidden with it. Its schedules don't start.
						</li>
					)}
					<li>
						The folder on disk and the repository on its git host are untouched.
						Add the same folder again to bring it all back.
					</li>
				</ul>
			}
			onConfirm={async () => {
				try {
					await remove.mutateAsync({ id, stopRunning: running > 0 });
				} catch (e) {
					// A thread that started since the preview is counted again before the retry.
					await preview.refetch();
					throw e;
				}
				onRemoved?.();
			}}
		/>
	);
}
