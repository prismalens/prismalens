// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";
import { SettingFormProvider } from "@/components/settings/form/setting-form";
import { PageList, SettingsFrame } from "@/components/settings/SettingsFrame";
import {
	SettingsResults,
	SettingsSearchBox,
	useSettingsQuery,
} from "@/components/settings/SettingsSearch";
import {
	AgentPage,
	ChangedSettings,
	SettingsForm,
} from "@/components/settings/settings-pages";
import {
	CHANGED_VIEW,
	FIRST_SETTINGS_TAB,
	SETTINGS_SECTIONS,
} from "@/components/settings/settings-sections";
import { PageHeader } from "@/components/shell/PageHeader";
import { PHONE, useMediaQuery } from "@/hooks/use-media-query";
import { orpc } from "@/lib/api/orpc-client";

export const Route = createFileRoute("/_authenticated/settings/")({
	component: () => (
		<SettingFormProvider>
			<SettingsPage />
		</SettingFormProvider>
	),
});

function SettingsPage() {
	const {
		tab: picked,
		agent,
		add,
	} = useSearch({
		from: "/_authenticated/settings",
	});
	const view = picked ?? FIRST_SETTINGS_TAB;
	const phone = useMediaQuery(PHONE);
	const queryClient = useQueryClient();

	// Actions on other screens change what these sections show; refetch on entry.
	useEffect(() => {
		queryClient.invalidateQueries({ queryKey: orpc.integrations.key() });
		queryClient.invalidateQueries({ queryKey: orpc.settings.key() });
	}, [queryClient]);

	// On the phone Settings lands on its page list; one opens, the Settings door returns here.
	if (phone && !picked) return <PhoneList />;

	return (
		<SettingsFrame
			section={view}
			title={SETTINGS_SECTIONS.find((s) => s.tab === view)?.label ?? "Changed"}
			wide={view === "usage"}
		>
			{view === CHANGED_VIEW ? (
				<ChangedSettings />
			) : view === "agent" && agent ? (
				<AgentPage id={agent} />
			) : (
				// Only the validated `true` opens Add project; the router's merge can keep a raw `add=0`.
				<SettingsForm key={view} tab={view} add={add === true} />
			)}
		</SettingsFrame>
	);
}

/** The phone's landing: search, then every page under its group (#848). */
function PhoneList() {
	const query = useSettingsQuery();
	return (
		<div
			className="flex h-full flex-col bg-canvas"
			data-testid="settings-frame"
		>
			<PageHeader title="Settings" />
			<nav
				className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-12"
				aria-label="Settings pages"
				data-testid="settings-section-list"
			>
				<SettingsSearchBox query={query} />
				{query ? <SettingsResults query={query} /> : <PageList />}
			</nav>
		</div>
	);
}
