// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl upgrade` offered an older version, run as the command (#1239 (c)). No case installs anything:
// each run passes `--check` or relies on the faked `spawnSync`.

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	current: "",
	workspace: "",
	fetch: vi.fn(async () => new Response(null, { status: 302 })),
	spawnSync: vi.fn(() => ({ status: 0 })),
	log: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		success: vi.fn(),
		start: vi.fn(),
	},
}));

vi.mock("consola", () => ({ default: h.log, consola: h.log }));
// Every install step goes through spawnSync.
vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
	spawnSync: h.spawnSync,
}));
vi.mock("../version.js", () => ({ cliVersion: () => h.current }));
// The machine's own service, workspace and install channel must not decide these cases.
vi.mock("../host/config/index.js", async (original) => ({
	...(await original<typeof import("../host/config/index.js")>()),
	installChannel: () => "npm",
	updateOwner: () => "npm",
	installedService: () => null,
	getAppDataDir: () => h.workspace,
}));

import { openTestHome } from "../../../../vitest.home.fixture.mjs";
import upgrade from "./upgrade.js";

const NIGHTLY = "0.5.7-nightly.20261127.37";

beforeEach(() => {
	h.workspace = mkdtempSync(join(tmpdir(), "pl-downgrade-"));
	openTestHome(h.workspace);
	mkdirSync(join(h.workspace, "config"), { recursive: true });
	vi.clearAllMocks();
	vi.stubEnv("PRISMALENS_RELEASE_BASE_URL", "https://downloads.example");
	vi.stubGlobal("fetch", h.fetch);
	vi.stubEnv("PRISMALENS_ALLOW_DOWNGRADE", "");
	vi.stubEnv("PRISMALENS_UPDATE_CHANNEL", "");
	// What npm's launcher tells the runtime it started.
	vi.stubEnv("PRISMALENS_LAUNCHER", "/usr/local/bin/pl");
	vi.stubEnv("PRISMALENS_LAUNCHER_NODE", "/usr/local/bin/node");
	vi.stubEnv("PRISMALENS_LAUNCHER_VERSION", "0.5.6");
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`exit ${code}`);
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(h.workspace, { recursive: true, force: true });
});

const run = (current: string, ...args: string[]) => {
	h.current = current;
	return runCommand(upgrade, { rawArgs: [...args, "--check"] });
};

const refusal = (pinned: string, current: string) =>
	`${pinned} is older than the ${current} installed. A workspace ${current} has migrated won't open in ${pinned}; see https://docs.prismalens.io/install/ before going back. Set PRISMALENS_ALLOW_DOWNGRADE=1 to install it anyway.`;

describe("pl upgrade checks release downloads", () => {
	const failed =
		"Couldn't check the downloads for 0.5.11. Try again in a few minutes.";

	it.each([
		[503, failed],
		[
			404,
			"0.5.11 is out but its downloads are still being built. Try again in a few minutes.",
		],
		[
			302,
			"0.5.11 is available on the stable channel (you have 0.5.10, installed with npm). Upgrade with: pl upgrade",
		],
	] as const)(
		"--check reports HTTP %i without installing",
		async (status, message) => {
			h.fetch
				.mockResolvedValueOnce(
					new Response(null, {
						status: 302,
						headers: {
							location:
								"https://github.com/prismalens/prismalens/releases/tag/v0.5.11",
						},
					}),
				)
				.mockResolvedValueOnce(new Response(null, { status }));

			await run("0.5.10");

			expect(h.fetch).toHaveBeenNthCalledWith(
				2,
				"https://downloads.example/v0.5.11/SHA256SUMS",
				expect.objectContaining({ method: "HEAD" }),
			);
			expect(h.log.info.mock.calls).toEqual([[message]]);
			expect(h.log.error).not.toHaveBeenCalled();
			expect(h.log.warn).not.toHaveBeenCalled();
			expect(process.exit).not.toHaveBeenCalled();
			expect(h.spawnSync).not.toHaveBeenCalled();
		},
	);

	it.each([
		["0.5.11", 503, failed],
		[
			"0.5.12",
			503,
			"Couldn't check the downloads for 0.5.12. Try again in a few minutes.",
		],
		[
			"0.5.11",
			404,
			"There is no PrismaLens 0.5.11 release with downloads attached.",
		],
	] as const)(
		"--version %s reports HTTP %i and exits 1 without installing",
		async (version, status, message) => {
			h.current = "0.5.10";
			h.fetch.mockResolvedValueOnce(new Response(null, { status }));

			await expect(
				runCommand(upgrade, { rawArgs: ["--version", version] }),
			).rejects.toThrow("exit 1");

			expect(h.fetch).toHaveBeenCalledExactlyOnceWith(
				`https://downloads.example/v${version}/SHA256SUMS`,
				expect.objectContaining({ method: "HEAD" }),
			);
			expect(h.log.error.mock.calls).toEqual([[message]]);
			expect(h.log.info).not.toHaveBeenCalled();
			expect(h.log.warn).not.toHaveBeenCalled();
			expect(h.spawnSync).not.toHaveBeenCalled();
		},
	);
});

describe("pl upgrade offered an older version (#1239)", () => {
	it.each([
		[NIGHTLY, ["--channel", "stable", "--version", "0.5.6"]],
		[NIGHTLY, ["--version", "0.5.6"]],
		["0.5.8", ["--version", "v0.5.6"]],
	])(
		"on npm at %s refuses %j and checks no download",
		async (current, args) => {
			await expect(run(current, ...args)).rejects.toThrow("exit 1");
			expect(h.log.error.mock.calls).toEqual([[refusal("0.5.6", current)]]);
			expect(h.fetch).not.toHaveBeenCalled();
			expect(h.log.info).not.toHaveBeenCalledWith(
				expect.stringContaining("is available"),
			);
		},
	);

	it("goes ahead under PRISMALENS_ALLOW_DOWNGRADE=1, naming the backup to restore", async () => {
		vi.stubEnv("PRISMALENS_ALLOW_DOWNGRADE", "1");
		await run(NIGHTLY, "--channel", "stable", "--version", "0.5.6");
		expect(h.log.error).not.toHaveBeenCalled();
		expect(h.log.warn.mock.calls).toEqual([
			[
				`Installing 0.5.6, older than the ${NIGHTLY} installed, because PRISMALENS_ALLOW_DOWNGRADE=1. If ${NIGHTLY} migrated the workspace, pl up refuses to start until you restore the backup in ${join(h.workspace, "data", "backups")} made before that migration.`,
			],
		]);
		expect(h.fetch).toHaveBeenCalledExactlyOnceWith(
			"https://downloads.example/v0.5.6/SHA256SUMS",
			expect.objectContaining({ method: "HEAD" }),
		);
		expect(h.log.info).toHaveBeenCalledWith(
			`0.5.6 is available on the stable channel (you have ${NIGHTLY}, installed with npm). Upgrade with: pl upgrade --version 0.5.6`,
		);
	});

	it("still takes a newer pin, its v dropped", async () => {
		await run("0.5.6", "--version", "v0.9.0");
		expect(h.log.error).not.toHaveBeenCalled();
		expect(h.log.warn).not.toHaveBeenCalled();
		expect(h.fetch).toHaveBeenCalledExactlyOnceWith(
			"https://downloads.example/v0.9.0/SHA256SUMS",
			expect.objectContaining({ method: "HEAD" }),
		);
		expect(h.log.info).toHaveBeenCalledWith(
			"0.9.0 is available on the stable channel (you have 0.5.6, installed with npm). Upgrade with: pl upgrade --version 0.9.0",
		);
	});

	it.each(["0.09.1", "0.9.1-nightly.20990101.01"])(
		"refuses --version %s before any download is checked",
		async (raw) => {
			await expect(run("0.5.6", "--version", raw)).rejects.toThrow("exit 1");
			expect(h.log.error.mock.calls).toEqual([
				[
					`--version takes an exact version like 0.5.1 or 0.5.2-nightly.20261111.1, not "${raw}".`,
				],
			]);
			expect(h.fetch).not.toHaveBeenCalled();
		},
	);
});

describe("pl upgrade --channel stable on a nightly (#1239)", () => {
	const current = "0.5.9-nightly.20261117.1";
	const channelFile = () => join(h.workspace, "config/channel.json");
	// Without --check, so an upgrade that went ahead would reach spawnSync.
	const switchToStable = (...args: string[]) => {
		writeFileSync(channelFile(), '{"channel":"nightly"}\n');
		h.current = current;
		return runCommand(upgrade, {
			rawArgs: ["--channel", "stable", ...args],
		});
	};

	it("with GitHub unreachable exits 0, saves stable, says it stays on the nightly and installs nothing", async () => {
		h.fetch.mockRejectedValueOnce(new TypeError("fetch failed"));

		await switchToStable();

		expect(process.exit).not.toHaveBeenCalled();
		expect(h.fetch).toHaveBeenCalledExactlyOnceWith(
			"https://github.com/prismalens/prismalens/releases/latest",
			expect.objectContaining({ method: "HEAD" }),
		);
		expect(h.log.info.mock.calls).toEqual([
			["Release channel set to stable."],
			[
				`This copy stays on nightly ${current} until a stable release newer than it is out. GitHub couldn't be reached to check for one now.`,
			],
		]);
		expect(h.log.error).not.toHaveBeenCalled();
		expect(h.log.warn).not.toHaveBeenCalled();
		expect(readFileSync(channelFile(), "utf8")).toBe('{"channel":"stable"}\n');
		expect(h.log.start).not.toHaveBeenCalled();
		expect(h.spawnSync).not.toHaveBeenCalled();
	});

	it("with a pinned older --version exits 1, still saves stable and installs nothing", async () => {
		await expect(switchToStable("--version", "0.5.8")).rejects.toThrow(
			"exit 1",
		);

		expect(h.log.error.mock.calls).toEqual([[refusal("0.5.8", current)]]);
		expect(h.log.info.mock.calls).toEqual([["Release channel set to stable."]]);
		expect(readFileSync(channelFile(), "utf8")).toBe('{"channel":"stable"}\n');
		expect(h.fetch).not.toHaveBeenCalled();
		expect(h.log.start).not.toHaveBeenCalled();
		expect(h.spawnSync).not.toHaveBeenCalled();
	});
});
