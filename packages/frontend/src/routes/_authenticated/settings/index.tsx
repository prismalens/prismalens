// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect } from "react";
import {
	FIRST_SETTINGS_TAB,
	SettingsFrame,
	settingsPageWord,
	shownNav,
} from "@/components/settings/SettingsFrame";
import {
	SettingsResults,
	SettingsSearchBox,
	useSettingsQuery,
} from "@/components/settings/SettingsSearch";
import { SETTINGS_PAGES } from "@/components/settings/settings-pages";
import type { SettingsTab } from "@/components/settings/settings-sections";
import {
	useHiddenPages,
	useOpenPage,
} from "@/components/settings/use-hidden-pages";
import { Pool, Row } from "@/components/shared/Row";
import { Loading } from "@/components/shared/State";
import { PageHeader } from "@/components/shell/PageHeader";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { orpc } from "@/lib/api/orpc-client";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/settings/")({
	component: SettingsPage,
});

const SECTIONS: Record<SettingsTab, { title: string; intro?: string }> = {
	general: { title: "General" },
	projects: { title: "Projects", intro: "Where your code lives." },
	triggers: { title: "Triggers", intro: "What starts threads." },
	models: {
		title: "Models",
		intro: "The agent and model each kind of thread starts on.",
	},
	permissions: {
		title: "Permissions",
		intro: "What an agent may do before it asks you.",
	},
	organizer: {
		title: "Agent-started threads",
		intro: "What threads agents start may do, and how many.",
	},
	shortcuts: {
		title: "Keyboard shortcuts",
		intro:
			"Remaps are kept on this instance, so every device you pair reads them.",
	},
	browser: {
		title: "Browser",
		intro: "The browser beside a thread, which you and its agent share.",
	},
	appearance: { title: "Appearance" },
	agent: {
		title: "Agents",
		intro:
			"The coding agent a run uses to read the code and the telemetry. It signs in on its own. Variables you add under an agent are stored encrypted and passed only to that agent.",
	},
	runs: {
		title: "Runs",
		intro:
			"Where a run checks out the code, and what is left of it afterwards.",
	},
	pullRequests: {
		title: "Pull requests",
		intro: "How threads follow pull requests and open new ones.",
	},
	gitHosts: {
		title: "Git hosts",
		intro: "Which account PrismaLens uses to read code and pull requests.",
	},
	notifications: {
		title: "Notifications",
		intro: "How threads reach you, and where reports go.",
	},
	devices: {
		title: "Devices",
		intro: "Phones and computers paired with this instance.",
	},
	usage: {
		title: "Usage",
		intro: "Tokens and cost from what the agents reported, and their limits.",
	},
	telemetry: {
		title: "Usage data",
		intro:
			"Counts that show which features get used. On unless you turn it off.",
	},
	previews: { title: "Previews" },
	about: { title: "About" },
};

function SettingsPage() {
	const {
		tab: asked,
		agent,
		add,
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

	// On the phone Settings lands on its sections; one opens, the Settings door returns here.
	if (phone && !picked) return <SectionList query={query} />;

	const section = SECTIONS[tab];
	const Page = SETTINGS_PAGES[tab];
	return (
		<SettingsFrame
			section={tab}
			title={section.title}
			intro={section.intro}
			wide={tab === "usage"}
		>
			{/* Only the validated `true` opens Add project; the router's merge can keep a raw `add=0`. */}
			{open === "waiting" ? (
				<Loading rows={3} />
			) : (
				<Page agent={agent} add={add === true} />
			)}
		</SettingsFrame>
	);
}

/**
 * The phone's landing: each page in one pool, flat (#848). The strip's
 * Settings door (Sidebar.tsx) returns a page here.
 */
function SectionList({ query }: { query: string }) {
	const hidden = useHiddenPages();
	return (
		<div
			className="flex h-full flex-col bg-canvas"
			data-testid="settings-frame"
		>
			<PageHeader title="Settings" />
			<nav
				className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-12"
				aria-label="Settings sections"
				data-testid="settings-section-list"
			>
				<SettingsSearchBox query={query} />
				{query ? (
					<SettingsResults query={query} />
				) : (
					<Pool>
						{/* A group's other pages are rows of their own, as in the desktop list. */}
						{shownNav(hidden)
							.flatMap((s) => [
								{ tab: s.tab, label: s.label, sub: false },
								...(s.pages ?? [])
									.filter((tab) => tab !== s.tab)
									.map((tab) => ({
										tab,
										label: settingsPageWord(tab),
										sub: true,
									})),
							])
							.map((e) => (
								<Row
									key={e.tab}
									className="relative min-h-14"
									label={
										<Link
											to="/settings"
											search={{ tab: e.tab }}
											className={cn(
												"after:absolute after:inset-0",
												e.sub && "pl-4",
											)}
											data-testid={`settings-section-${e.tab}`}
										>
											{e.label}
										</Link>
									}
									trailing={<ChevronRight className="size-4 text-text-3" />}
								/>
							))}
					</Pool>
				)}
			</nav>
		</div>
	);
}
