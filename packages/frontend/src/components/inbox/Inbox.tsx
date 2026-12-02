// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { InboxTiles } from "@/components/inbox/InboxTiles";
import { matches } from "@/components/inbox/inbox-model";
import { NeedsYou } from "@/components/inbox/NeedsYou";
import {
	RecentlyResolved,
	SetupCard,
} from "@/components/inbox/RecentlyResolved";
import { useInboxGroups } from "@/components/inbox/use-arrivals";
import {
	useActiveIncidents,
	useRecentlyResolved,
} from "@/components/inbox/use-inbox-data";
import { Working } from "@/components/inbox/Working";
import { SetupLine, useSetupProgress } from "@/components/incidents/SetupLine";
import { Empty, Problem } from "@/components/shared/State";

/** The inbox (spec §1): tiles, Needs you, Working, Recently resolved. */
export function Inbox({ filter, now }: { filter: string; now: number | null }) {
	const active = useActiveIncidents();
	const recent = useRecentlyResolved();
	const setup = useSetupProgress();
	const loading = active.isLoading || !setup.loaded || now === null;
	const { groups, arrived } = useInboxGroups(
		active.incidents,
		filter,
		!loading,
	);
	return (
		<div
			className="flex flex-col gap-4 px-4 pt-3 pb-6"
			aria-busy={loading || undefined}
			data-testid="inbox"
		>
			<InboxTiles
				incidents={active.incidents}
				now={now ?? 0}
				agentReady={setup.steps.agent}
				loading={loading}
			/>
			{loading ? (
				<section className="flex flex-col gap-2" aria-label="Needs you">
					<h2 className="text-title">To look at</h2>
					<div className="pool flex flex-col gap-2.5 px-4 py-3.5">
						<div className="shimmer h-3.5 w-[30%] rounded-[4px]" />
						{[0, 1, 2].map((i) => (
							<div key={i} className="shimmer h-9 rounded-control" />
						))}
					</div>
				</section>
			) : active.error && active.incidents.length === 0 ? (
				<Problem
					text="The inbox did not load."
					onRetry={() => active.refetch()}
				/>
			) : !setup.steps.agent ? (
				<section className="flex flex-col gap-2" aria-label="Needs you">
					<h2 className="text-title">To look at</h2>
					<SetupCard done={setup.done} />
				</section>
			) : (
				<>
					<SetupLine />
					{groups.length > 0 ? (
						<NeedsYou groups={groups} now={now ?? 0} arrived={arrived} />
					) : (
						<section className="flex flex-col gap-2" aria-label="Needs you">
							<h2 className="text-title">To look at</h2>
							<Empty
								text={filter ? "Nothing matches." : "Nothing needs you."}
								testId="needs-empty"
							/>
						</section>
					)}
				</>
			)}
			{!loading && setup.steps.agent && (
				<Working
					incidents={active.incidents.filter((i) => matches(i, filter))}
					now={now ?? 0}
				/>
			)}
			{now !== null && (
				<RecentlyResolved
					rows={recent.rows.filter((i) => matches(i, filter))}
					now={now}
				/>
			)}
		</div>
	);
}
