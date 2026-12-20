// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	BROWSER_SETTINGS_DEFAULTS,
	CRON_LIMIT_DEFAULTS,
	DEFAULT_NOTIFY_PREFS,
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	DEFAULT_THREAD_CONTEXT_SETTINGS,
	DISPATCH_CONCURRENCY_DEFAULT,
	THREAD_TITLE_LENGTH,
	THREAD_TREE_DEFAULTS,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { allSettings } from "@/components/kit/registry";

const at = (root: unknown, path: string): unknown =>
	path
		.split(".")
		.reduce<unknown>(
			(o, k) =>
				typeof o === "object" && o !== null
					? (o as Record<string, unknown>)[k]
					: undefined,
			root,
		);

/** The value the contracts hold for one settings row and path, or `NONE` when no constant covers it. */
const NONE = Symbol("no constant");
function stored(key: string, path: string | undefined): unknown {
	if (path === undefined) return NONE;
	switch (key) {
		case "threads.tree":
			return at(THREAD_TREE_DEFAULTS, path);
		case "threads.context":
			return at(DEFAULT_THREAD_CONTEXT_SETTINGS, path);
		case "threads.list":
			return path.startsWith("cron.")
				? at(CRON_LIMIT_DEFAULTS, path.slice("cron.".length))
				: NONE;
		case "attention.prefs":
			return at(DEFAULT_NOTIFY_PREFS, path);
		case "runWorkspace.global":
			return at(DEFAULT_RUN_WORKSPACE_SETTINGS, path);
		case "browser.agent":
			return at(BROWSER_SETTINGS_DEFAULTS, path);
		case "HARNESS":
			if (path === "threadTitles.maxLength") return THREAD_TITLE_LENGTH.default;
			if (path === "concurrency.total") return DISPATCH_CONCURRENCY_DEFAULT;
			return NONE;
		default:
			return NONE;
	}
}

const covered = allSettings().flatMap((s) => {
	if (
		"nav" in s ||
		!("value" in s.default) ||
		s.store.kind !== "settings"
	)
		return [];
	const expected = stored(s.store.key, s.store.path);
	return expected === NONE
		? []
		: [{ id: s.id, actual: s.default.value, expected }];
});

describe("a setting's registered default", () => {
	it("covers the entries stored in rows the contracts hold a defaults constant for", () => {
		const ids = covered.map((c) => c.id);
		const missing = [
			"organizer.perStarter",
			"organizer.cronJobs",
			"agent.runsAtOnce",
			"agent.agentBrowser",
			"models.titlesMaxLength",
			"notifications.when",
			"runs.workspaceMethod",
			"pullRequests.links",
		].filter((id) => !ids.includes(id));
		expect(missing).toEqual([]);
	});

	it("equals the constant the contracts and server read, for every covered entry", () => {
		const mismatches = covered
			.filter((c) => c.actual !== c.expected)
			.map(
				(c) =>
					`${c.id}: registered ${JSON.stringify(c.actual)}, contracts hold ${JSON.stringify(c.expected)}`,
			);
		expect(mismatches).toEqual([]);
	});
});
