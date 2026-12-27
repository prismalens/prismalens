// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChangesAgainst } from "@prismalens/wire";
import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { Picker } from "@/components/kit/Picker";
import { useHost } from "@/lib/host/session";

/** The row that lets PrismaLens find the base; a branch can't be named with a space. */
const AUTOMATIC = "automatic base";

/** What the changes are compared with: "vs main". Pressing it picks another branch, kept with the thread. */
export function ChangesBase({
	runId,
	repo,
	against,
}: {
	runId: string;
	repo: string;
	against: ChangesAgainst | null;
}) {
	const { orpc } = useHost();
	const client = useQueryClient();
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const query = useDeferredValue(typed.trim());
	const bases = useQuery({
		...orpc.threadRuns.getChangesBases.queryOptions({
			input: { id: runId, repo, ...(query ? { query } : {}) },
		}),
		enabled: open,
		placeholderData: keepPreviousData,
	});
	const pick = useMutation({
		mutationKey: ["threadRuns", "setChangesBase"],
		mutationFn: (branch: string | null) =>
			orpc.threadRuns.setChangesBase.call({ id: runId, repo, branch }),
		onSettled: () =>
			client.invalidateQueries({ queryKey: orpc.threadRuns.getChanges.key() }),
	});
	const automatic = bases.data?.automatic;
	return (
		<Picker
			label="Compare with"
			side="bottom"
			testId="changes-base"
			listTestId="changes-base-list"
			display={{ name: against ? `vs ${against.name}` : "vs start" }}
			value={against?.picked ? against.name : AUTOMATIC}
			disabled={pick.isPending}
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				setTyped("");
			}}
			onQuery={setTyped}
			searchPlaceholder="Search branches"
			emptyText={
				bases.isError
					? "Branches did not load"
					: bases.isPending
						? "Loading branches"
						: "No branch matches"
			}
			onChange={(id) => pick.mutate(id === AUTOMATIC ? null : id)}
			options={[
				...(query
					? []
					: [
							{
								id: AUTOMATIC,
								name: automatic ? `Automatic (${automatic})` : "Automatic",
								testId: "changes-base-automatic",
							},
						]),
				...(bases.data?.branches ?? []).map((b) => ({
					id: b.name,
					name: b.name,
				})),
			]}
		/>
	);
}
