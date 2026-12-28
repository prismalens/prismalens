// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createFileRoute } from "@tanstack/react-router";
import { memo } from "react";
import { CitationsProvider } from "@/components/thread/composer/citations";
import { scopedChangesOptions } from "@/components/thread/diff/use-scoped-changes";
import { panelSearchOf } from "@/components/thread/panel/panel-model";
import { ThreadPage } from "@/components/thread/ThreadPage";
import { threadLanding } from "@/components/thread/thread-landing";
import { orpc } from "@/lib/api/orpc-client";
import { hostOf } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";
import { prefetchWindow } from "@/lib/thread-window/prefetch";

/** The page reads its address itself, so a change of tab or scope never redraws it from here. */
const Page = memo(ThreadPage);

/** A project or no-subject thread's own page (#1020). */
export const Route = createFileRoute("/_authenticated/threads/$id")({
	// `find` and `at` open find on a palette message hit (#1101 category 19 item 4).
	validateSearch: (s: Record<string, unknown>) => ({
		...panelSearchOf(s),
		...(typeof s.find === "string" && s.find ? { find: s.find } : {}),
		...(typeof s.at === "string" && s.at ? { at: s.at } : {}),
		// `ask` lands on that ask's card at the box: phone Home's rows link here.
		...(typeof s.ask === "string" && s.ask ? { ask: s.ask } : {}),
	}),
	loaderDeps: ({ search }) => ({
		changes: search.panel === "changes",
		scope: search.scope,
		turn: search.turn,
	}),
	// The record, the transcript's first page and an open diff's files start as the route matches,
	// beside its code, so none waits in series behind another (#1101 category 12). Never awaited.
	loader: ({ params, context, deps, preload }) => {
		// Opening marks it seen as the route matches, not after the page's code lands on a slow link (#1101 cat 2.2).
		if (!preload)
			void ownError(
				"Quiet: the open thread marks itself seen",
				hostOf(context.queryClient).client.threads.visit({ id: params.id }),
			).then(
				() =>
					context.queryClient.invalidateQueries({
						queryKey: orpc.threads.feed.key(),
					}),
				() => {},
			);
		void context.queryClient.prefetchQuery(
			hostOf(context.queryClient).orpc.threadRuns.get.queryOptions({
				input: { id: params.id },
			}),
		);
		prefetchWindow(
			context.queryClient,
			params.id,
			threadLanding(context.queryClient, params.id),
		);
		if (deps.changes)
			void context.queryClient.prefetchQuery(
				scopedChangesOptions(
					context.queryClient,
					params.id,
					deps.scope ?? "all",
					deps.turn,
				),
			);
	},
	component: function ThreadRoute() {
		const { id } = Route.useParams();
		return (
			<CitationsProvider key={id} threadId={id}>
				<Page id={id} />
			</CitationsProvider>
		);
	},
});
