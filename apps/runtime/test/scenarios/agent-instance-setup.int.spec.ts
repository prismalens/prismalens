// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentInstance, HarnessesResponse } from "@prismalens/wire";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installFakeAgent } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });
const pl = new ScenarioApp();
beforeAll(async () => {
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { threadTitles: { enabled: false } } });
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

const add = (harness: string, label: string) =>
	pl.api<AgentInstance>("/settings/agent-instances", { method: "POST", body: { harness, label } });
const change = (id: string, body: Record<string, unknown>) =>
	pl.fetchAs("PATCH", `/settings/agent-instances/${id}`, body);
const shown = async (id: string) =>
	(await pl.api<HarnessesResponse>("/settings/harnesses")).instances.find((i) => i.id === id);
const program = (folder: string, name: string) => {
	const bin = join(pl.workspace, folder);
	mkdirSync(bin, { recursive: true });
	const [path] = installFakeAgent(bin, { binaries: [name], stateDir: join(pl.workspace, `${folder}-state`) });
	return `${path}${process.platform === "win32" ? ".cmd" : ""}`;
};

/** How the agent of a new thread was started, as the program whose state is `state` logged it. */
async function startOn(harness: string, agentInstance?: string, state = pl.fakeState) {
	const { threadId } = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "hello", harness, ...(agentInstance ? { agentInstance } : {}) },
	});
	const thread = await eventually(
		() => pl.thread(threadId),
		(t) => t.status === "completed",
		"the turn",
		30_000,
	);
	return readFileSync(join(state, "starts.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l))
		.find((s) => s.sessionId === thread.acpSessionId);
}

it("runs an instance with its own program, folder, launch arguments and variables, and leaves the agent's own setup alone", async () => {
	const command = program("work-claude", "claude");
	const configDir = join(pl.workspace, "work-config");
	mkdirSync(configDir);
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: {
			launchArgs: { "claude-code": ["--debug"] },
			env: { "claude-code": { HARNESS_ENV: "main" } },
		},
	});
	const { id } = await add("claude-code", "Second");
	const saved = await change(id, {
		label: "Work",
		command,
		configDir,
		launchArgs: ["--add-dir", "/a b"],
		env: { ANTHROPIC_API_KEY: "work-key", HARNESS_ENV: "work" },
	});
	expect(saved.status).toBe(200);
	const body = await saved.text();
	expect(body).not.toContain("work-key");
	expect(JSON.parse(body)).toMatchObject({
		id,
		label: "Work",
		home: configDir,
		command,
		configDir,
		launchArgs: ["--add-dir", "/a b"],
		envNames: ["ANTHROPIC_API_KEY", "HARNESS_ENV"],
	});

	const work = await startOn("claude-code", id);
	expect(work.extraArgs).toEqual({ "add-dir": "/a b" });
	expect(work).toMatchObject({
		env: {
			ANTHROPIC_API_KEY: "work-key",
			CLAUDE_CODE_EXECUTABLE: command,
			CLAUDE_CONFIG_DIR: configDir,
			HARNESS_ENV: "work",
		},
	});
	const main = await startOn("claude-code");
	expect(main).toMatchObject({
		extraArgs: { debug: null },
		env: { ANTHROPIC_API_KEY: null, CLAUDE_CONFIG_DIR: null, HARNESS_ENV: "main" },
	});
	expect(main.env.CLAUDE_CODE_EXECUTABLE).not.toBe(command);
});

it("goes back to the agent's program and PrismaLens's folder when a field is cleared, and keeps the fields left out", async () => {
	const command = program("other-opencode", "opencode");
	const { id, home } = await add("opencode", "Side");
	const configDir = join(pl.workspace, "side-data");
	mkdirSync(configDir);
	await change(id, { command, configDir, launchArgs: ["--log-level", "DEBUG"], env: { HARNESS_ENV: "side" } });
	const own = await startOn("opencode", id, join(pl.workspace, "other-opencode-state"));
	expect(own.args.slice(0, 3)).toEqual(["--log-level", "DEBUG", "acp"]);
	expect(own.env).toMatchObject({ HARNESS_ENV: "side", XDG_DATA_HOME: join(configDir, "data") });

	await change(id, { command: null, configDir: null, env: { HARNESS_ENV: null } });
	expect(await shown(id)).toMatchObject({
		home,
		configDir: null,
		label: "Side",
		command: null,
		launchArgs: ["--log-level", "DEBUG"],
		envNames: [],
	});
	const back = await startOn("opencode", id);
	expect(back.args.slice(0, 3)).toEqual(["--log-level", "DEBUG", "acp"]);
	expect(back.env).toMatchObject({ HARNESS_ENV: null, XDG_DATA_HOME: join(home, "data") });
});

/** One pair for every refusal below, which change neither: the route takes few new instances a minute. */
let pair: Promise<{ other: AgentInstance; id: string }> | undefined;
const keptPair = () => {
	pair ??= (async () => {
		const other = await add("claude-code", "Other");
		mkdirSync(other.home, { recursive: true });
		return { other, id: (await add("claude-code", "Kept")).id };
	})();
	return pair;
};

it.each([
	{ field: "a program that isn't there", body: () => ({ command: join(pl.workspace, "nope") }), says: "No program at" },
	{ field: "another instance's folder", body: (other: AgentInstance) => ({ configDir: join(other.home, "..") }), says: "Pick another folder" },
	{
		field: "a link to another instance's folder",
		body: (other: AgentInstance) => {
			const link = join(pl.workspace, "linked-config");
			symlinkSync(other.home, link, "junction");
			return { configDir: link };
		},
		says: "Pick another folder",
	},
	{ field: "a folder's variable", body: () => ({ env: { CLAUDE_CONFIG_DIR: "/x" } }), says: "Config directory" },
	{ field: "a folder the instance decides", body: () => ({ env: { ANTHROPIC_CONFIG_DIR: "/x" } }), says: "own folder" },
])("refuses $field and keeps what the instance had", async ({ body, says }) => {
	const { other, id } = await keptPair();
	const before = await shown(id);
	const refused = await change(id, { label: "Changed", ...body(other) });
	expect({ status: refused.status, message: ((await refused.json()) as { message: string }).message }).toEqual({
		status: 400,
		message: expect.stringContaining(says),
	});
	expect(await shown(id)).toEqual(before);
});

it("removes an instance without touching the folder the person picked for it", async () => {
	const configDir = join(pl.workspace, "kept-config");
	mkdirSync(configDir);
	writeFileSync(join(configDir, "settings.json"), "{}");
	const { id } = await add("claude-code", "Leaving");
	expect((await change(id, { configDir })).status).toBe(200);
	expect((await pl.fetchAs("POST", "/agents/instances/remove", { id })).status).toBe(200);
	expect(await shown(id)).toBeUndefined();
	expect(existsSync(join(configDir, "settings.json"))).toBe(true);
});
