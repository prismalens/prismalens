// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessesResponse } from "@prismalens/wire";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });
const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const save = (body: Record<string, unknown>) =>
	pl.fetchAs("PATCH", "/settings/harness", { threadTitles: { enabled: false }, ...body });

/** How the agent of a new thread on `harness` was started. */
async function startOn(harness: string) {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "hello", harness },
	});
	const thread = await eventually(
		() => pl.thread(threadId),
		(t) => t.status === "completed",
		"the turn",
		30_000,
	);
	const file = join(pl.fakeState, "starts.jsonl");
	const starts = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
	return starts.map((l) => JSON.parse(l)).find((s) => s.sessionId === thread.acpSessionId);
}

it("starts Claude Code and OpenCode with the launch arguments the person set for each", async () => {
	const saved = await save({
		launchArgs: {
			"claude-code": ["--add-dir", "/a b", "--verbose"],
			opencode: ["--log-level", "DEBUG"],
		},
	});
	expect(saved.status).toBe(200);
	expect(await startOn("claude-code")).toMatchObject({
		extraArgs: { "add-dir": "/a b", verbose: null },
	});
	const opencode = await startOn("opencode");
	expect(opencode.args.slice(0, 3)).toEqual(["--log-level", "DEBUG", "acp"]);

	await save({ launchArgs: { "claude-code": null } });
	expect(await startOn("claude-code")).toMatchObject({ extraArgs: null });
});

it("refuses arguments Claude Code's adapter can't pass on, and keeps the ones it had", async () => {
	await save({ launchArgs: { "claude-code": ["--verbose"] } });
	const refused = await save({ launchArgs: { "claude-code": ["-p", "hi"] } });
	expect({ status: refused.status, body: await refused.json() }).toMatchObject({
		status: 400,
		body: { message: "Write -p as --name or --name value." },
	});
	const kept = await pl.api<{ launchArgs?: unknown }>("/settings/harness");
	expect(kept.launchArgs).toMatchObject({ "claude-code": ["--verbose"] });
});

it("lists an agent by the name the person gave it, and by its own once cleared", async () => {
	const label = async () =>
		(await pl.api<HarnessesResponse>("/settings/harnesses")).harnesses.find(
			(h) => h.id === "claude-code",
		)?.label;
	await save({ names: { "claude-code": "  Work Claude " } });
	expect(await label()).toBe("Work Claude");
	await save({ names: { "claude-code": null } });
	expect(await label()).toBe("Claude Code");
});
