// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Settings (#523, study-v3 §2): the sidebar swaps to the pages with Back
 * at its foot (#848); the chosen page's rows fill the frame. `tab` names it.
 */
import { HARNESS_IDS, type HarnessId } from "@prismalens/wire/config/harness";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import {
	SETTINGS_SECTIONS,
	type SettingsTab,
} from "@/components/settings/settings-sections";

export type { SettingsTab };

const TABS: readonly SettingsTab[] = SETTINGS_SECTIONS.map((s) => s.tab);

/** Tabs from before #848, and where each now lives. */
export const LEGACY_SETTINGS_TABS: Readonly<
	Record<string, { tab: SettingsTab; hash?: string }>
> = {
	harness: { tab: "agent" },
	integrations: { tab: "notifications" },
	danger: { tab: "about", hash: "danger-zone" },
};

/**
 * The router spreads this over the raw search, so an unknown tab is overwritten, not omitted (w8-2).
 * `agent` opens one agent's page under Agent (#907).
 * `repositoryId` rides the raw search unvalidated: the agent page uses it only for a listed project (#1180).
 */
export const validateSettingsSearch = (
	search: Record<string, unknown>,
): {
	tab?: SettingsTab;
	agent?: HarnessId;
	repositoryId?: string;
	/** Projects opens Add project: Add project in the palette and elsewhere lands here. */
	add?: true;
	/** Tools opens one server's page. */
	server?: string;
	/** A sign-in to a server came back from the service. */
	signIn?: "done" | "failed";
	/** Connected apps opens one app's page. */
	app?: string;
	legacy?: string;
	legacyAgent?: string;
	q?: string;
} => {
	const tab = TABS.includes(search.tab as SettingsTab)
		? (search.tab as SettingsTab)
		: undefined;
	const agent =
		tab === "agent" && HARNESS_IDS.includes(search.agent as HarnessId)
			? (search.agent as HarnessId)
			: undefined;
	// An old tab survives validation under its own key, so beforeLoad can still move it.
	const old =
		typeof search.tab === "string" ? search.tab.replace(/"/g, "") : "";
	const legacy = !tab && (old === "schedules" || old in LEGACY_SETTINGS_TABS);
	const q =
		typeof search.q === "string" && search.q.trim()
			? search.q.slice(0, 100)
			: undefined;
	const server =
		tab === "tools" &&
		typeof search.server === "string" &&
		/^[a-z0-9][a-z0-9-]{0,39}$/.test(search.server)
			? search.server
			: undefined;
	const signIn =
		tab === "tools" && (search.signIn === "done" || search.signIn === "failed")
			? search.signIn
			: undefined;
	const app =
		tab === "apps" && typeof search.app === "string" && search.app
			? search.app.slice(0, 100)
			: undefined;
	const asked = search.add;
	const add =
		(tab === "projects" || (tab === "agent" && !agent)) &&
		(asked === true || asked === 1 || asked === "1" || asked === "true");
	return {
		tab,
		agent,
		// Named even when refused: the router merges search over the raw query, so a dropped key
		// would let `add=0` through.
		add: add ? (true as const) : undefined,
		server,
		signIn,
		app,
		...(q ? { q } : {}),
		...(legacy ? { legacy: old } : {}),
		...(legacy && typeof search.agent === "string"
			? { legacyAgent: search.agent }
			: {}),
	};
};

/** The new home of an old `?tab=`, read from the raw query (validation drops it); `?tab=harness&agent=` keeps its agent. */
export function legacySettingsTarget(
	searchStr: string,
): { tab: SettingsTab; hash?: string; agent?: HarnessId } | undefined {
	const query = new URLSearchParams(searchStr);
	const read = (key: string) => query.get(key)?.replace(/^"|"$/g, "");
	const raw = read("tab");
	const to = raw ? LEGACY_SETTINGS_TABS[raw] : undefined;
	if (!to) return undefined;
	const { agent } = validateSettingsSearch({
		tab: to.tab,
		agent: read("agent"),
	});
	return agent ? { ...to, agent } : to;
}

export const Route = createFileRoute("/_authenticated/settings")({
	validateSearch: validateSettingsSearch,
	beforeLoad: ({ location, search }) => {
		// A page load has already stripped the old tab from the URL; validation kept it (#1020).
		const raw = search?.legacy
			? `?${new URLSearchParams({
					tab: search.legacy,
					...(search.legacyAgent ? { agent: search.legacyAgent } : {}),
				})}`
			: location.searchStr;
		// Schedules moved to Settings (#1020); old links still land there.
		if (new URLSearchParams(raw).get("tab")?.replace(/"/g, "") === "schedules")
			throw redirect({
				to: "/settings",
				search: { tab: "triggers" },
				replace: true,
			});
		const to = legacySettingsTarget(raw);
		if (to)
			throw redirect({
				to: "/settings",
				search: { tab: to.tab, agent: to.agent },
				hash: to.hash,
				replace: true,
			});
	},
	component: () => <Outlet />,
	// A cold load draws the frame's outline while the page's code arrives, never a blank page (#1101 cat 4).
	pendingMs: 200,
	pendingComponent: SettingsPending,
});

function SettingsPending() {
	return (
		<div
			className="flex h-full flex-col bg-canvas"
			aria-busy
			data-testid="settings-pending"
		>
			<div className="flex min-h-0 flex-1 pr-4 pl-[calc(1rem+var(--page-shift))]">
				<div className="mx-auto flex w-full max-w-(--lane-w) flex-col gap-3 pt-6">
					<div className="shimmer h-8 w-1/3 rounded-[4px]" />
					<div className="shimmer h-40 rounded-pool" />
					<div className="shimmer h-24 rounded-pool" />
				</div>
			</div>
		</div>
	);
}
