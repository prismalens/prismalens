// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl upgrade` with a launchd service on a fake Cellar; `spawnSync` is faked, so nothing is installed.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "citty";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	workspace: "",
	// launchd has let the stopped job go: it has nothing to print.
	spawnSync: vi.fn((_cmd: string, args: string[]) => ({ status: args[0] === "print" ? 113 : 0, stdout: "", stderr: "" })),
	log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), success: vi.fn(), start: vi.fn() },
}));

vi.mock("consola", () => ({ default: h.log, consola: h.log }));
vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
	spawnSync: h.spawnSync,
}));
vi.mock("../version.js", () => ({ cliVersion: () => "0.5.1" }));
vi.mock("../host/config/index.js", async (original) => ({
	...(await original<typeof import("../host/config/index.js")>()),
	installChannel: () => "homebrew",
	updateOwner: () => "homebrew",
	serviceManagerKind: () => "launchd",
	installedService: () => ({ unitPath: "/unit.plist", workspace: h.workspace, port: 1 }),
	getAppDataDir: () => h.workspace,
}));

import { openTestHome } from "../../../../vitest.home.fixture.mjs";
import upgrade from "./upgrade.js";
import { readOutcome, readTrial } from "./upgrade-trial.js";

let root: string;
const execPath = process.execPath;
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "pl-brew-")));
	h.workspace = join(root, "home");
	mkdirSync(h.workspace);
	openTestHome(h.workspace);
	vi.clearAllMocks();
	vi.stubEnv("PRISMALENS_UPDATE_CHANNEL", "");
	vi.stubEnv("PRISMALENS_RELEASE_BASE_URL", "https://downloads.example");
	vi.stubGlobal(
		"fetch",
		vi.fn(
			async () =>
				new Response(null, {
					status: 302,
					headers: { location: "https://github.com/prismalens/prismalens/releases/tag/v0.5.2" },
				}),
		),
	);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`exit ${code}`);
	});
});
afterEach(() => {
	process.execPath = execPath;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")(
	"starts the current version again, with no trial, when brew upgrade leaves the formula where it was (skipped on Windows: no Homebrew)",
	async () => {
		mkdirSync(join(root, "Cellar/prismalens/0.5.1"), { recursive: true });
		mkdirSync(join(root, "opt"));
		symlinkSync("../Cellar/prismalens/0.5.1", join(root, "opt/prismalens"));
		const brew = join(root, "bin/brew");
		mkdirSync(join(root, "bin"));
		writeFileSync(brew, "", { mode: 0o755 });
		vi.stubEnv("PATH", join(root, "bin"));
		process.execPath = join(root, "Cellar/prismalens/0.5.1/libexec/node/bin/node");

		await expect(runCommand(upgrade, { rawArgs: ["--trial-seconds", "1"] })).rejects.toThrow("exit 1");

		expect(h.log.error.mock.calls).toEqual([
			[
				"brew upgrade prismalens left PrismaLens on 0.5.1: Homebrew may not have 0.5.2 yet. Run pl upgrade again in a few minutes.",
			],
		]);
		const ran = h.spawnSync.mock.calls.map(([cmd, args]) => [cmd, ...args].join(" "));
		expect(ran.indexOf(`${brew} upgrade prismalens`)).toBeGreaterThan(0);
		expect(ran.at(-1)).toContain("launchctl");
		expect(ran.slice(ran.indexOf(`${brew} upgrade prismalens`) + 1).join("\n")).toContain("bootstrap");
		expect(readTrial(h.workspace)).toBeNull();
		expect(readOutcome(h.workspace)).toMatchObject({
			from: "0.5.1",
			to: "0.5.2",
			result: "rolled-back",
			reason: "Homebrew didn't install a newer version",
		});
	},
);
