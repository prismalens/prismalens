// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Maintaining managed copies: what changes on disk, and what a running agent refuses.
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { homePaths, openHome } from "../../host/config/index.js";
import { HARNESS_REGISTRY, type HarnessId } from "@prismalens/wire/config/harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentChannels } from "./agent-channels.js";
import { AgentInstallService } from "./agent-install.service.js";
import { useAgentProgram } from "./agent-use.js";
import type { HarnessService } from "./harness.service.js";
import { ManagedAgentsService } from "./managed-agents.service.js";

vi.setConfig({ testTimeout: 5_000 });

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "maintain-"));
	vi.stubEnv("PRISMALENS_HOME", home);
	openHome(home);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

const write = (path: string, body: string) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, body);
};

/** Every entry under `dir`: folders by name, files with their bytes. */
function snapshot(dir: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
		const path = join(e.parentPath, e.name);
		out[relative(dir, path)] = e.isFile()
			? readFileSync(path).toString("base64")
			: "<dir>";
	}
	return out;
}

/** An installed copy as the installer leaves it on disk. */
function installed(component: string, version: string) {
	const dir = homePaths().agentBin(component);
	const entry = process.platform === "win32" ? "agent.exe" : "agent";
	const body = `${component} ${version}`;
	write(join(dir, version, entry), body);
	chmodSync(join(dir, version, entry), 0o755);
	write(
		join(dir, version, ".complete"),
		JSON.stringify({
			entry,
			entrySha256: createHash("sha256").update(body).digest("hex"),
			pathDirs: [],
		}),
	);
	write(
		join(dir, "state.json"),
		JSON.stringify({ active: version, previous: null }),
	);
	return dir;
}

const BUSY = "This agent is busy. Try again when it finishes.";
const VERBS = ["rollback", "repair", "remove"] as const;

function setup() {
	const installs = new AgentInstallService({ home, qualify: async () => {} });
	const harness = {
		prepareManagedSelection: () => async () => false,
		getSettings: async () => ({ harness: "auto" }),
		updateSettings: async () => ({ harness: "auto" }),
	};
	return new ManagedAgentsService(
		{ refresh: async () => false } as unknown as AgentChannels,
		installs,
		harness as unknown as HarnessService,
		{} as ConstructorParameters<typeof ManagedAgentsService>[3],
		{ resetGeneration: () => 0, resetSince: () => false },
	);
}

function cliOf(agent: HarnessId) {
	const cli = HARNESS_REGISTRY[agent].managed?.cli;
	if (!cli) throw new Error(`${agent} has no managed CLI`);
	return cli;
}

/** 1.2.3 active over 1.2.2, so every operation has something to change. */
function twoVersions(component: string) {
	installed(component, "1.2.2");
	const dir = installed(component, "1.2.3");
	write(
		join(dir, "state.json"),
		JSON.stringify({ active: "1.2.3", previous: "1.2.2" }),
	);
	return dir;
}

const state = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));

function withAdapter() {
	const found = (Object.keys(HARNESS_REGISTRY) as HarnessId[]).find(
		(id) => HARNESS_REGISTRY[id].managed?.adapter,
	);
	const adapter = found && HARNESS_REGISTRY[found].managed?.adapter;
	if (!found || !adapter) throw new Error("no agent has a managed adapter");
	return { agent: found, cli: cliOf(found), adapter };
}

describe("removing a managed copy", () => {
	it("deletes the CLI copy and leaves the instance's sign-in and history byte for byte", async () => {
		const copy = installed(cliOf("codex"), "1.2.3");
		const instance = join(homePaths().agentInstance("inst-1"), "home");
		write(join(instance, "auth.json"), '{"token":"fixture"}');
		write(join(instance, "sessions", "2026", "history.jsonl"), '{"n":1}\n');
		mkdirSync(join(instance, "empty"));
		const before = snapshot(instance);

		await setup().maintain("codex", "remove");

		expect(existsSync(copy)).toBe(false);
		expect(snapshot(instance)).toEqual(before);
	});

	it.each([
		["cli", undefined],
		["adapter", "adapter"],
	] as const)("removes only the %s copy", async (_, target) => {
		const { agent, cli, adapter } = withAdapter();
		const cliDir = installed(cli, "1.2.3");
		const adapterDir = installed(adapter, "1.2.3");

		await setup().maintain(agent, "remove", target);

		expect([existsSync(cliDir), existsSync(adapterDir)]).toEqual(
			target ? [true, false] : [false, true],
		);
	});
});

describe("rolling back and repairing", () => {
	it("makes the previous version active and keeps the one it left", async () => {
		const dir = twoVersions(cliOf("codex"));

		const service = setup();
		const expected = { active: "1.2.3", previous: "1.2.2" };
		await expect(service.maintain("codex", "rollback", "cli", { ...expected, active: "1.2.4" })).rejects.toMatchObject({ code: "CONFLICT" });
		await service.maintain("codex", "rollback", "cli", expected);
		await expect(service.maintain("codex", "rollback", "cli", expected)).rejects.toMatchObject({ code: "CONFLICT" });

		expect(state(dir)).toEqual({ active: "1.2.2", previous: "1.2.3" });
	});

	it("leaves an intact copy exactly as it was on repair", async () => {
		const dir = twoVersions(cliOf("codex"));
		const before = snapshot(dir);

		await setup().maintain("codex", "repair");

		expect(snapshot(dir)).toEqual(before);
	});
});

describe("reading the installed copies", () => {
	it("reports the active and previous version and the bytes on disk", async () => {
		const dir = twoVersions(cliOf("codex"));
		const size = Object.values(snapshot(dir))
			.filter((value) => value !== "<dir>")
			.reduce((sum, value) => sum + Buffer.from(value, "base64").length, 0);

		const program = await setup().program("codex");

		expect(program.cli).toEqual({
			active: "1.2.3",
			previous: "1.2.2",
			sizeOnDisk: size,
			newest: null,
			phase: "idle",
		});
	});
});

describe("a running agent", () => {
	it.each(VERBS)("refuses %s, changes nothing, then allows it once released", async (verb) => {
		const dir = twoVersions(cliOf("codex"));
		const before = snapshot(dir);
		const service = setup();
		const release = useAgentProgram("codex");
		try {
			await expect(service.maintain("codex", verb)).rejects.toMatchObject({
				code: "CONFLICT",
				message: BUSY,
			});
			expect(snapshot(dir)).toEqual(before);
		} finally {
			release();
		}

		await expect(service.maintain("codex", verb)).resolves.not.toThrow();
	});

	it.each(VERBS)("still refuses %s while a second run holds the agent", async (verb) => {
		twoVersions(cliOf("codex"));
		const first = useAgentProgram("codex");
		const second = useAgentProgram("codex");
		first();
		try {
			await expect(setup().maintain("codex", verb)).rejects.toMatchObject({
				message: BUSY,
			});
		} finally {
			second();
		}
	});

	it.each(VERBS)("does not block %s for another agent", async (verb) => {
		const dir = twoVersions(cliOf("codex"));
		const release = useAgentProgram("claude-code");
		try {
			await setup().maintain("codex", verb);
		} finally {
			release();
		}

		expect(existsSync(join(dir, "state.json"))).toBe(verb !== "remove");
	});

	it("cannot start while its program is changing", async () => {
		twoVersions(cliOf("codex"));
		const running = setup().maintain("codex", "remove");

		expect(() => useAgentProgram("codex")).toThrow(
			"This agent's program is changing. Try again when it finishes.",
		);
		await running;
		useAgentProgram("codex")();
	});
});
