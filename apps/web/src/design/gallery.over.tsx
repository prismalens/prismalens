// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NO_CHECKS } from "@prismalens/wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { CaseOf } from "@/components/kit/actions";
import {
	OverLine,
	type OverLineProps,
} from "@/components/thread/over/OverLine";
import type { threadOver } from "@/components/thread/over/over.surface";
import { OVER_ROOM } from "@/components/thread/over/room";
import type { PullRequestView } from "@/components/thread/panel/PullRequests";
import { saveErrors } from "@/lib/save-errors";
import { cn } from "@/lib/utils";
import type { GallerySection } from "./gallery";

const pull = (n: number, title: string, on: boolean): PullRequestView => ({
	id: `over-pr-${n}`,
	url: `https://example.com/acme/orders/pull/${n}`,
	host: "github",
	repo: "acme/orders",
	number: n,
	title,
	state: "open",
	review: "none",
	checks: NO_CHECKS,
	conflicts: false,
	tone: "open",
	source: "agent",
	fetchedAt: "2026-11-05T12:00:00Z",
	...(on && {
		watch: {
			state: "watching",
			reason: null,
			since: "2026-11-05T11:00:00Z",
			until: null,
		},
	}),
});

const PLAN = [
	{ content: "Restore the index", status: "completed", priority: "high" },
	{ content: "Time the orders query", status: "completed", priority: "high" },
	{ content: "Run the slow tests", status: "in_progress", priority: "medium" },
	{ content: "Write the change up", status: "pending", priority: "low" },
] as OverLineProps["plan"];

interface OverState {
	id: string;
	title: string;
	props?: Partial<OverLineProps>;
}

/** Every case `over.surface.ts` names for a state of a part; one missing is a type error. */
const CASES = {
	"over-all": {
		id: "over-all",
		title: "A watched pull request and a plan",
		props: {
			plan: PLAN,
			pulls: [
				pull(412, "Fix the slow orders query", true),
				pull(415, "Show the retry count on the orders page", false),
			],
		},
	},
	"over-none": {
		id: "over-none",
		title: "Nothing goes on: the room stays, empty",
	},
	"over-tools": {
		id: "over-tools",
		title: "None of its tools reached the agent",
		props: { toolConnections: { first: false }, plan: PLAN },
	},
} satisfies Record<CaseOf<typeof threadOver>, OverState>;
export const overCases: OverState[] = Object.values(CASES);

/** The line on fixtures, over an empty message box, in the room the conversation keeps for it. */
export function OverStage({ state }: { state: OverState }) {
	const threadId = `over-${state.id}`;
	const [client] = useState(() => {
		const q = new QueryClient({
			mutationCache: saveErrors(),
			defaultOptions: {
				queries: {
					staleTime: Number.POSITIVE_INFINITY,
					refetchOnMount: false,
					refetchOnWindowFocus: false,
					refetchOnReconnect: false,
					retryOnMount: false,
				},
			},
		});
		return q;
	});
	return (
		<QueryClientProvider client={client}>
			<div className="[--lane-pl:1rem] [--lane-w:47.5rem]">
				<div
					className={cn("@container relative", OVER_ROOM, "h-(--over-h)")}
					data-testid="over-room"
				>
					<OverLine
						threadId={threadId}
						live={false}
						agent="claude-code"
						plan={null}
						pulls={[]}
						toolConnections={undefined}
						onOpenPr={() => {}}
						{...state.props}
					/>
				</div>
				<div className="px-4">
					<div className="raised h-14 rounded-pool" aria-hidden />
				</div>
			</div>
		</QueryClientProvider>
	);
}

export const overSections: GallerySection[] = [
	{
		id: "over-line",
		title: "Over the message box: what goes on beside the conversation",
		render: () => (
			<div className="flex flex-col gap-6">
				{overCases.map((s) => (
					<div
						key={s.id}
						className="flex min-w-0 flex-col gap-2"
						data-kit-state={s.id}
					>
						<span className="text-meta text-text-3">{s.title}</span>
						<OverStage state={s} />
					</div>
				))}
			</div>
		),
	},
];
