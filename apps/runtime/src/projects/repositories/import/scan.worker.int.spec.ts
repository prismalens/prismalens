// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The real readers (#1239 (a), (e)): each agent's reader in its own worker thread over a real home. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.setConfig({ testTimeout: 5_000 }); // slowest test 231 ms; 3x, rounded up to the second, at least 5 s (#1154)
import { volumesFixedFor } from "./__fixtures__/fake-disk.js";
import { nodeProbeIo, ProjectScanner, workerReader } from "./scan.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pl-import-worker-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("workerReader (#1239 (a))", () => {
	it("finds a Claude Code transcript's folder and a Codex rollout's folder from a real home, through worker threads", async () => {
		const home = join(root, "home");
		const claudeDir = join(root, "work", "claude-proj");
		const codexDir = join(root, "work", "codex-proj");
		mkdirSync(claudeDir, { recursive: true });
		mkdirSync(codexDir, { recursive: true });
		const transcript = join(home, ".claude", "projects", "bucket", "s.jsonl");
		mkdirSync(join(transcript, ".."), { recursive: true });
		writeFileSync(transcript, `${JSON.stringify({ type: "user", cwd: claudeDir })}\n`);
		const rollout = join(home, ".codex", "sessions", "2026", "12", "01", "rollout-1.jsonl");
		mkdirSync(join(rollout, ".."), { recursive: true });
		writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { cwd: codexDir } })}\n`);
		const t1 = new Date("2026-12-01T10:00:00Z");
		const t2 = new Date("2026-11-30T10:00:00Z");
		utimesSync(transcript, t1, t1);
		utimesSync(rollout, t2, t2);

		const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined };
		const scanner = new ProjectScanner({
			platform: process.platform,
			env,
			home,
			tmpdir: join(root, "not-temp"),
			dataDir: join(root, "data"),
			agents: [
				{ id: "claude-code", name: "Claude Code" },
				{ id: "codex", name: "Codex" },
			],
			runRoots: () => [],
			startReader: workerReader({ env, home, platform: process.platform }),
			listVolumes: async () => volumesFixedFor(root),
			readMountinfo: async () => "22 1 8:1 / / rw - ext4 /dev/sda1 rw",
			io: nodeProbeIo,
			now: () => Date.UTC(2026, 11, 2),
		});
		const out = await scanner.scan(() => false);
		expect(out.candidates.map((c) => [c.name, c.lastUsed, c.agents.map((a) => a.agent)])).toEqual([
			["claude-proj", t1.getTime(), ["claude-code"]],
			["codex-proj", t2.getTime(), ["codex"]],
		]);
		expect(out.agents.map((a) => [a.agent, a.state, a.found])).toEqual([
			["claude-code", "found", 1],
			["codex", "found", 1],
		]);
	}, 30_000);
});
