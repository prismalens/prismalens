// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef } from "react";
import { BackMark, PageTop } from "@/components/settings/PageTop";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import {
	SettingsResults,
	SettingsSearchBox,
	useSettingsQuery,
} from "@/components/settings/SettingsSearch";
import { SETTINGS_PAGES } from "@/components/settings/settings-pages";
import {
	FIRST_SETTINGS_TAB,
	SETTINGS_SECTIONS,
	type SettingsTab,
	shownNav,
} from "@/components/settings/settings-sections";
import {
	useHiddenPages,
	useOpenPage,
} from "@/components/settings/use-hidden-pages";
import { useLeave } from "@/components/settings/use-leave";
import { useWaits, WaitsMark } from "@/components/settings/use-waits";
import { Pool, Row } from "@/components/shared/Row";
import { SettingGroup } from "@/components/shared/SettingRow";
import { Loading } from "@/components/shared/State";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { orpc } from "@/lib/api/orpc-client";

export const Route = createFileRoute("/_authenticated/settings/")({
	component: SettingsPage,
});

/** What a page is for, behind the ? beside its heading. */
const INTRO: Partial<Record<SettingsTab, string>> = {
	projects: "Where your code lives.",
	triggers: "What starts threads.",
	models: "The agent and model each kind of thread starts on.",
	permissions: "What an agent may do before it asks you.",
	organizer: "What threads agents start may do, and how many.",
	shortcuts:
		"Remaps are kept on this instance, so every device you pair reads them.",
	browser: "The browser beside a thread, which you and its agent share.",
	agent:
		"The coding agent a run uses to read the code and the telemetry. It signs in on its own. Variables you add under an agent are stored encrypted and passed only to that agent.",
	tools:
		"Services your agents can use, such as an issue tracker. Each one is an MCP server.",
	apps: "Apps that read and start your threads, such as Claude Code in a terminal. They connect over MCP.",
	runs: "Where a run checks out the code, and what is left of it afterwards.",
	pullRequests: "How threads follow pull requests and open new ones.",
	gitHosts: "Which account PrismaLens uses to read code and pull requests.",
	notifications: "How threads reach you, and where reports go.",
	devices: "Phones and computers paired with this instance.",
	usage: "Tokens and cost from what the agents reported, and their limits.",
	telemetry:
		"Counts that show which features get used. On unless you turn it off.",
};
const LABEL = new Map(SETTINGS_SECTIONS.map((s) => [s.tab, s.label]));

function SettingsPage() {
	const {
		tab: asked,
		agent,
		add,
		server,
		signIn,
		app,
	} = useSearch({
		from: "/_authenticated/settings",
	});
	const open = useOpenPage(asked);
	const picked = open === "waiting" ? asked : open;
	const tab = picked ?? FIRST_SETTINGS_TAB;
	const query = useSettingsQuery();
	const phone = useMediaQuery(PHONE);
	const queryClient = useQueryClient();

	// Actions on other screens change what these sections show; refetch on entry.
	useEffect(() => {
		queryClient.invalidateQueries({ queryKey: orpc.integrations.key() });
		queryClient.invalidateQueries({ queryKey: orpc.settings.key() });
	}, [queryClient]);

	// A result, or a phone's row, is gone once it opens its page: the focus goes to the new title.
	const view = `${picked ?? ""}?${query}`;
	const seen = useRef(view);
	useEffect(() => {
		if (seen.current === view) return;
		seen.current = view;
		if (document.activeElement === document.body)
			document
				.querySelector<HTMLElement>("[data-title-row] h1")
				?.focus({ preventScroll: true });
	}, [view]);

	// On the phone Settings lands on its sections; one opens, the Settings door returns here.
	if (phone && !picked) return <SectionList query={query} />;

	const Page = SETTINGS_PAGES[tab];
	return (
		// Keyed, so each page opens at its top.
		<SettingsFrame
			key={tab}
			title={LABEL.get(tab) ?? "Settings"}
			intro={INTRO[tab]}
			wide={tab === "usage"}
			lane={tab === "projects"}
		>
			{/* Only the validated `true` opens Add project; the router's merge can keep a raw `add=0`. */}
			{open === "waiting" ? (
				<Loading rows={3} />
			) : (
				<Page
					agent={agent}
					add={add === true}
					server={server}
					signIn={signIn}
					app={app}
				/>
			)}
		</SettingsFrame>
	);
}

/** The phone's landing: every page under its heading, with the search above. */
function SectionList({ query }: { query: string }) {
	const leave = useLeave();
	const hidden = useHiddenPages();
	const waits = useWaits();
	return (
		<div
			className="h-full overflow-y-auto bg-canvas px-4 pb-12"
			data-testid="settings-frame"
		>
			<PageTop
				title="Settings"
				back={
					<button type="button" onClick={leave}>
						<BackMark />
					</button>
				}
			/>
			<nav aria-label="Settings sections" data-testid="settings-section-list">
				<SettingsSearchBox query={query} />
				{query ? (
					<SettingsResults query={query} />
				) : (
					shownNav(hidden).map(({ group, pages }) => (
						<SettingGroup key={group} title={group}>
							<Pool>
								{pages.map(({ tab, label }) => (
									<Row
										key={tab}
										className="relative min-h-14"
										label={
											<Link
												to="/settings"
												search={{ tab }}
												className="after:absolute after:inset-0"
												data-testid={`settings-section-${tab}`}
											>
												{label}
											</Link>
										}
										trailing={
											<>
												<WaitsMark count={waits(tab)} />
												<ChevronRight className="size-4 text-text-3" />
											</>
										}
									/>
								))}
							</Pool>
						</SettingGroup>
					))
				)}
			</nav>
		</div>
	);
}
