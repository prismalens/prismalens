// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useAgentChoice } from "./agent-choice";

const h = vi.hoisted(() => ({
	harnesses: {} as Record<string, unknown>,
	settings: {} as Record<string, unknown>,
}));
vi.mock("@/lib/api/hooks", () => ({
	useHarnesses: () => h.harnesses,
	useHarnessSettings: () => h.settings,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const query = (data: unknown, isLoading: boolean, isError = false) => ({
	data,
	isLoading,
	isPending: data === undefined && !isError,
	isError,
});
const loading = query(undefined, true);
const failed = query(undefined, false, true);
const agents = query({ harnesses: [] }, false);
const settings = query({}, false);

const seen: unknown[] = [];
function Probe() {
	seen.push((useAgentChoice() as { unread?: boolean }).unread);
	return null;
}

it.each([
	["both are loading", loading, loading, false],
	["the agents are still loading", loading, settings, false],
	["the settings are still loading", agents, loading, false],
	["both have data", agents, settings, false],
	["the agent list failed", failed, settings, true],
	["the settings failed", agents, failed, true],
	["the agent list failed while the settings load", failed, loading, true],
	["the settings failed while the agents load", loading, failed, true],
	[
		"a refetch failed with data held",
		query({ harnesses: [] }, false, true),
		query({}, false, true),
		false,
	],
])("unread when %s", async (_, harnessesQuery, settingsQuery, unread) => {
	h.harnesses = harnessesQuery;
	h.settings = settingsQuery;
	seen.length = 0;
	const root = createRoot(document.createElement("div"));
	await act(async () => root.render(<Probe />));
	await act(async () => root.unmount());
	expect(seen).toEqual([unread]);
});
