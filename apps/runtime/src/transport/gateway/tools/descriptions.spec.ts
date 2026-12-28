// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { annotationsFor, inputSchemaOf, runView } from "../../../integrations/harness/index.js";
import { describe, expect, it } from "vitest";
import type { ThreadCaller } from "../../../threads/tools/caller.js";
import { type GatewayToolData, gatewayTools, threadToolset } from "./index.js";
import { HOUSE_RULES } from "@prismalens/wire/schemas";

/** Tool data is only read when a tool runs; describing them needs none. */
const NO_DATA = new Proxy({}, { get: () => ({}) }) as GatewayToolData;
const tools = gatewayTools(NO_DATA);
const every = runView(tools, { search: true }).direct.filter(
	(t) => t.name === "pl_tools_search" || t.name === "pl_tools_call",
);

/** Tools that answer before the work is done: they say so, and that polling is wrong. */
const ASYNC = new Set([
	"pl_thread_start",
	"pl_thread_send",
	"pl_thread_stop",
	"pl_propose_action",
	"pl_project_add",
]);
/** For an app it answers once the project is added, so there is nothing to poll. */
const WHEN_DONE = "pl_project_add outside";

/** The same tools as a connected app reads them. */
const outside = threadToolset(() => undefined, {} as ThreadCaller).map((t) => ({ ...t, name: `${t.name} outside` }));

it("a connected app is told which tools only look: adding a project, and starting, messaging and stopping a thread are not among them", () => {
	const looks = { readOnlyHint: true, openWorldHint: false };
	const acts = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
	expect(Object.fromEntries(outside.map((t) => [t.name.replace(" outside", ""), annotationsFor(t.effect, t.world, t.runsCode)]))).toEqual({
		pl_catalog: looks,
		pl_thread_list: looks,
		pl_thread_read: looks,
		pl_thread_wait: looks,
		pl_thread_start: acts,
		pl_thread_send: acts,
		pl_thread_stop: acts,
		pl_project_add: acts,
	});
	const inside = tools.find((t) => t.name === "pl_thread_send");
	expect(annotationsFor(inside?.effect ?? "read")).toEqual(acts);
});

describe("every tool description follows the checklist (#1024 spec F, decision 6)", () => {
	for (const tool of [...tools, ...every, ...outside])
		it(`${tool.name}`, () => {
			const d = tool.description;
			expect(d, "when to use it").toMatch(/\bUse it\b/);
			expect(d, "when not to").toMatch(/\bNot for\b/);
			expect(d, "links, not ids; and what `next` means").toContain(HOUSE_RULES);
			if ("requestId" in tool.input.shape)
				expect(d, "its idempotency key").toMatch(/`requestId` is your key/);
			// Browser tools act on the open web and answer when done, with no card of ours (79de724ca).
			if (ASYNC.has(tool.name) || (tool.effect === "act" && tool.world !== "open" && tool.name !== WHEN_DONE)) {
				expect(d, "asynchronous").toMatch(/Asynchronous|never blocks/);
				expect(d, "no polling").toMatch(/[Dd]o not poll/);
			}
		});

	it("pl_pr_subscribe says an event can come again after a restart or a usage-limit resume", () => {
		const d = tools.find((t) => t.name === "pl_pr_subscribe")?.description ?? "";
		expect(d).toContain("restart or a usage-limit resume");
	});

	it("covers thread discovery, reading, starting and proposals", () => {
		const names = tools.map((t) => t.name);
		for (const n of ["pl_thread_list", "pl_thread_read", "pl_thread_start", "pl_propose_action"])
			expect(names).toContain(n);
		expect(every.map((t) => t.name).sort()).toEqual(["pl_tools_call", "pl_tools_search"]);
	});

	it("the summed description and schema characters of PR and cron tools divided by 4 is under 2500 tokens", () => {
		const targetNames = [
			"pl_pr_create",
			"pl_pr_link",
			"pl_pr_subscribe",
			"pl_pr_unsubscribe",
			"pl_pr_subscriptions",
			"pl_wakeup_schedule",
			"pl_cron_create",
			"pl_cron_list",
			"pl_cron_delete",
		];
		const subset = tools.filter((t) => targetNames.includes(t.name));
		expect(subset.map((t) => t.name).sort()).toEqual([...targetNames].sort());
		const totalChars = subset.reduce(
			(sum, t) => sum + t.description.length + JSON.stringify(inputSchemaOf(t)).length,
			0,
		);
		const tokens = totalChars / 4;
		expect(tokens).toBeLessThan(2500);
	});
});
