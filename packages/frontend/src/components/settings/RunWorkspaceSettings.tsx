// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DEFAULT_SETTLE_AFTER_DAYS,
	type RunWorkspaceGlobal,
	type RunWorkspaceSettings as Settings,
	type WorkIn,
	type WorkspaceRemoval,
} from "@prismalens/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { settingOf } from "@/components/kit/registry";
import { BrowseButton } from "@/components/projects/AddProjectDialog";
import { KeptWorkspaceRows } from "@/components/run/KeptWorkspaces";
import {
	FIELDS,
	FieldEditor,
	HELP,
	REASONS,
} from "@/components/run-workspace/WorkspaceFields";
import { Mono } from "@/components/shared/Mono";
import { MutationError } from "@/components/shared/MutationError";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup, SettingRow } from "@/components/shared/SettingRow";
import { Empty, Loading, Problem } from "@/components/shared/State";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	useThreadSettings,
	useUpdateThreadSettings,
} from "@/lib/api/hooks/use-threads-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { sizeWord } from "@/lib/evidence-files";

/**
 * Free space (#1101 git.worktree-disk): the free space left, and every run's workspace by
 * size, largest first, each with Remove. A full disk's Blocked thread opens this.
 */
export function DiskGroup() {
	const options = orpc.runWorkspaces.disk.queryOptions();
	const query = useQuery(options);
	const data = query.data;
	const used = (data?.workspaces ?? []).reduce((n, w) => n + (w.bytes ?? 0), 0);
	return (
		<SettingGroup
			title="Disk"
			count={data?.workspaces.length}
			testId="run-workspace-disk"
			description={
				data ? (
					<span className="tabular-nums" data-testid="run-workspace-disk-free">
						{data.freeBytes === null
							? "Free space unknown"
							: `${sizeWord(data.freeBytes)} free`}
						{data.workspaces.length > 0 &&
							` · Workspaces use ${sizeWord(used)}`}
					</span>
				) : undefined
			}
		>
			{query.isLoading ? (
				<Loading rows={2} />
			) : data?.workspaces.length ? (
				<Pool>
					<KeptWorkspaceRows
						workspaces={data.workspaces}
						canEdit={data.canEdit}
						refresh={options.queryKey}
					/>
				</Pool>
			) : (
				<Empty text="No workspaces on disk" />
			)}
		</SettingGroup>
	);
}

/** What was removed or kept after a run, and why. */
export function RecentRemovals() {
	const removals = useQuery(orpc.runWorkspaces.removals.queryOptions());
	const rows = removals.data?.removals ?? [];
	return (
		<SettingGroup
			title="Recent removals"
			count={rows.length || undefined}
			testId="run-workspace-removals"
		>
			{removals.isPending ? (
				<Loading rows={2} />
			) : removals.isError ? (
				<Problem
					text="Couldn't read what was removed."
					onRetry={() => void removals.refetch()}
				/>
			) : rows.length ? (
				<Pool>
					{rows.slice(0, 30).map((r) => (
						<RemovalRow key={`${r.dir}-${r.at}`} removal={r} />
					))}
				</Pool>
			) : (
				<Empty text="No workspace has been removed or kept yet" />
			)}
		</SettingGroup>
	);
}

function RemovalRow({ removal: r }: { removal: WorkspaceRemoval }) {
	const reason = REASONS[r.reason] ?? r.reason;
	const teardown =
		r.teardown && r.teardown.status !== "ok"
			? ` Teardown ${r.teardown.status === "capped" ? "was cut off at 60 seconds" : "failed"}.`
			: "";
	return (
		<Row
			label={<Mono className="truncate">{r.dir}</Mono>}
			meta={`${r.removed ? "Removed" : "Kept"}: ${reason}.${teardown} ${new Date(r.at).toLocaleString()}`}
		/>
	);
}
