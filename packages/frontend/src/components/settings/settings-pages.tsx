// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { HarnessId } from "@prismalens/config/harness";
import type { ComponentType } from "react";
import { Loading, Problem } from "@/components/shared/State";
import { lazyPart } from "@/lib/lazy";
import type { SettingsTab } from "./settings-sections";

const options = {
	now: true,
	failed: (retry: () => void) => (
		<Problem text="This page didn't load." onRetry={retry} />
	),
} as const;

/** One agent's own page, under Agents. */
export const AgentPage: ComponentType<{ id: HarnessId }> = lazyPart(
	() => import("./AgentDetail").then((m) => m.AgentDetail),
	<Loading rows={3} />,
	options,
);

/** Every page's rows, drawn from the registry; a page's lists load on their own (form/panels). */
export const SettingsForm = lazyPart(
	(): Promise<ComponentType<{ tab: SettingsTab; add?: boolean }>> =>
		import("./form/SettingsForm").then((m) => m.SettingsForm),
	<Loading rows={5} />,
	options,
);

export const ChangedSettings = lazyPart(
	(): Promise<ComponentType> =>
		import("./form/SettingsForm").then((m) => m.ChangedSettings),
	<Loading rows={3} />,
	options,
);

// A cold load starts the form's code with the route's, not after its first render (#1130).
if (typeof window !== "undefined" && location.pathname === "/settings")
	void SettingsForm.preload(true).catch(() => {});
