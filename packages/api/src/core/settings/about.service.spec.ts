// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP_UPDATE_CHECK } from "@prismalens/config";
import { AboutSchema } from "@prismalens/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AboutService, latestBackup } from "./about.service.js";

const TAG = "https://github.com/prismalens/prismalens/releases/tag/v99.0.0";

/** HEAD answers: the latest redirect, then SHA256SUMS present or not. */
function github(sumsAttached: boolean): typeof fetch {
	return (async (url: string) =>
		String(url).endsWith("/SHA256SUMS")
			? new Response(null, { status: sumsAttached ? 302 : 404 })
			: new Response(null, { status: 302, headers: { location: TAG } })) as unknown as typeof fetch;
}

let workspace: string;
let restoreHome: () => void;
beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "pl-about-"));
	restoreHome = openTestHome(workspace).restore;
	mkdirSync(join(workspace, "config"), { recursive: true });
	mkdirSync(join(workspace, "cache/update"), { recursive: true });
});
afterEach(() => {
	restoreHome();
	rmSync(workspace, { recursive: true, force: true });
});

function about(
	env: NodeJS.ProcessEnv,
	fetchImpl: typeof fetch,
	build: string | null = "abc1234",
) {
	const s = new AboutService();
	s.env = env;
	s.fetchImpl = fetchImpl;
	s.now = () => 1_000_000;
	s.build = build;
	return s.get();
}

describe("AboutService", () => {
	it("gives a stable Homebrew CLI the command that installs and activates nightly", async () => {
		const execPath = Object.getOwnPropertyDescriptor(process, "execPath");
		Object.defineProperty(process, "execPath", {
			...execPath,
			value: "/opt/homebrew/Cellar/prismalens/0.6.0/libexec/bin/node",
		});
		try {
			const result = await about(
				{ PRISMALENS_UPDATE_CHANNEL: "nightly", PRISMALENS_UPDATE_CHECK: "off" },
				github(false),
			);
			expect(result.channel).toBe("homebrew");
			expect(result.upgradeCommand).toBe(
				"brew install --skip-link prismalens/tap/prismalens-nightly && brew unlink prismalens && brew link prismalens-nightly",
			);
		} finally {
			if (execPath) Object.defineProperty(process, "execPath", execPath);
		}
	});

	it("uses the desktop parent's nightly result without probing GitHub from the backend", async () => {
		const originalSend = process.send;
		const requests: unknown[] = [];
		process.send = ((message: { id: string; kind: string; channel: string }) => {
			requests.push({ kind: message.kind, channel: message.channel });
			queueMicrotask(() => {
				process.emit("message", {
					kind: DESKTOP_UPDATE_CHECK,
					id: message.id,
					latest: "99.0.0-nightly.20261207.1",
				}, undefined);
			});
			return true;
		}) as typeof process.send;
		const fetchRelease = vi.fn<typeof fetch>(async () => {
			throw new Error("desktop checks belong to Electron");
		});
		try {
			const result = await about(
				{
					PRISMALENS_RUN_MODE: "electron",
					PRISMALENS_APP_OWNER: "native-appimage",
					PRISMALENS_DESKTOP_UPDATE_IPC: "1",
					PRISMALENS_UPDATE_CHANNEL: "nightly",
				},
				fetchRelease,
			);
			expect(fetchRelease).not.toHaveBeenCalled();
			expect(requests).toEqual([{ kind: DESKTOP_UPDATE_CHECK, channel: "nightly" }]);
			expect(result.update).toMatchObject({
				check: "checked",
				latest: "99.0.0-nightly.20261207.1",
				available: true,
			});
		} finally {
			process.send = originalSend;
		}
	});

	it("checks GitHub itself and reports a newer release with its notes", async () => {
		const a = await about({}, github(true));
		expect(a.update).toMatchObject({
			latest: "99.0.0",
			available: true,
			disabledBy: null,
			releaseNotesUrl: TAG,
		});
		expect(a.channel).toBe("npm");
		expect(a.upgradeCommand).toBe("npm install -g prismalens@latest");
		expect(a.uninstallCommand).toBe("npm uninstall -g prismalens");
	});

	it("announces no update to a source checkout, which carries no pack-time build", async () => {
		const a = await about({}, github(true), null);
		expect(a.update).toMatchObject({ latest: "99.0.0", available: false });
		expect(a.build).toBe(null);
	});

	it("doesn't announce a release whose downloads aren't attached yet", async () => {
		const a = await about({}, github(false));
		expect(a.update.available).toBe(false);
		expect(a.update.latest).toBe(null);
	});

	it("names the switch that turned the check off and asks GitHub nothing", async () => {
		let called = false;
		const spy = (async () => {
			called = true;
			return new Response(null, { status: 302 });
		}) as unknown as typeof fetch;
		const a = await about({ DO_NOT_TRACK: "1" }, spy);
		expect(a.update.disabledBy).toBe("DO_NOT_TRACK");
		expect(called).toBe(false);
	});

	it("names the installer's commands for an installer copy", async () => {
		const a = await about({ PRISMALENS_INSTALL: "standalone", PRISMALENS_UPDATE_CHECK: "off" }, github(true));
		expect(a.channel).toBe("installer");
		expect(a.uninstallCommand).toContain(
			process.platform === "win32" ? "-Uninstall" : "--uninstall",
		);
	});

	it("exposes the build commit sha or null on the about endpoint", async () => {
		const a = await about({}, github(false));
		expect("build" in a).toBe(true);
		expect(a.build === null || typeof a.build === "string").toBe(true);

		const service = new AboutService();
		(service as unknown as { build: string | null }).build = "ccf3624";
		const custom = await service.get();
		expect(custom.build).toBe("ccf3624");
	});

	it("reports updateChannel details for an installer install", async () => {
		const a = await about({ PRISMALENS_INSTALL: "standalone", PRISMALENS_UPDATE_CHECK: "off" }, github(false));
		expect(a.updateChannel).toEqual({
			current: "stable",
			fromEnv: false,
			nightlyBlockedBy: null,
			nightlyBlockedText: null,
			leavingNightly: null,
			nightlyBuild: false,
		});
	});

	it("reports updateChannel details with env PRISMALENS_UPDATE_CHANNEL=nightly on npm install", async () => {
		const a = await about({ PRISMALENS_UPDATE_CHANNEL: "nightly", PRISMALENS_UPDATE_CHECK: "off" }, github(false));
		expect(a.updateChannel?.current).toBe("nightly");
		expect(a.updateChannel?.fromEnv).toBe(true);
	});
});

describe("AboutService update check results", () => {
	it.each(["stable", "nightly"])("reports a GitHub 503 on %s as a failed check", async (channel) => {
		const result = await about({ PRISMALENS_UPDATE_CHANNEL: channel }, async () => new Response(null, { status: 503 }));
		expect(result.update).toMatchObject({ check: "failed", available: false, latest: null });
	});
	it("reports a rejected GitHub request as a failed check", async () => {
		const result = await about({}, async () => { throw new Error("offline"); });
		expect(result.update).toMatchObject({ check: "failed", available: false, latest: null });
	});
	it("reports downloads without checksums as pending", async () => {
		const result = await about({}, github(false));
		expect(result.update).toMatchObject({ check: "pending", available: false, latest: null });
	});
	it("reports an error fetching checksums as failed", async () => {
		const result = await about({}, async (url) => String(url).endsWith("/SHA256SUMS")
			? new Response(null, { status: 503 })
			: new Response(null, { status: 302, headers: { location: TAG } }));
		expect(result.update).toMatchObject({ check: "failed", available: false, latest: null });
	});
	it("uses the result of a check when the workspace can't write the cache", async () => {
		const { mkdirSync } = await import("node:fs");
		mkdirSync(join(workspace, "cache/update/check.json"));
		const result = await about({}, github(true));
		expect(result.update).toMatchObject({ check: "checked", available: true, latest: "99.0.0" });
	});
	it("gives a desktop download instruction without a terminal command", async () => {
		const result = await about({ PRISMALENS_RUN_MODE: "electron", PRISMALENS_APP_OWNER: "native-nsis" }, github(true));
		expect(result.updateAction).toEqual({ kind: "download", label: "Download the desktop installer", url: TAG });
	});
});

describe("AboutService nightly by owner, and the channel it then follows (#1239)", () => {
	const spawned = (owner: string | undefined): NodeJS.ProcessEnv => ({
		PRISMALENS_RUN_MODE: "electron",
		PRISMALENS_APP_OWNER: owner,
		PRISMALENS_UPDATE_CHECK: "off",
	});

	it.each([
		["native-nsis", null, null, "nightly"],
		["native-dmg", null, null, "nightly"],
		["native-deb", null, null, "nightly"],
		["scoop", null, null, "nightly"],
		["unknown", "unknown_owner", "PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.", "stable"],
		[undefined, "unknown_owner", "PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.", "stable"],
		["garbage", "unknown_owner", "PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.", "stable"],
	])(
		"a spawned backend owned by %s with nightly saved reports block %s and the text for it: %s",
		async (owner, block, text, current) => {
			writeFileSync(
				join(workspace, "config/channel.json"),
				JSON.stringify({ channel: "nightly" }),
			);
			const a = await about(spawned(owner), github(false));
			expect(a.updateChannel?.nightlyBlockedBy).toBe(block);
			expect(a.updateChannel?.nightlyBlockedText).toBe(text);
			expect(a.updateChannel?.current).toBe(current);
		},
	);

	/** A whole About answer from the service, with `nightlyBlockedBy` replaced. */
	const parsedWith = async (nightlyBlockedBy: unknown) => {
		const a = await about(spawned("native-nsis"), github(false));
		return AboutSchema.safeParse({
			...a,
			updateChannel: { ...a.updateChannel, nightlyBlockedBy },
		});
	};

	it.each(["no_nightly_package", "unknown_owner", null])(
		"the contract takes an About whose nightlyBlockedBy is %s",
		async (block) => {
			const parsed = await parsedWith(block);
			expect(parsed.error).toBe(undefined);
			expect(parsed.data?.updateChannel?.nightlyBlockedBy).toBe(block);
		},
	);

	it("the contract no longer takes an About whose nightlyBlockedBy is not_npm", async () => {
		const parsed = await parsedWith("not_npm");
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues.map((i) => i.path)).toEqual([
			["updateChannel", "nightlyBlockedBy"],
		]);
	});
});

describe("AboutService nightly build", () => {
	it("reports nightlyBuild from the running version, not the saved channel", async () => {
		const stable = await about({ PRISMALENS_UPDATE_CHECK: "off" }, github(false));
		expect(stable.updateChannel?.nightlyBuild).toBe(false);

		const s = new AboutService();
		s.env = { PRISMALENS_UPDATE_CHECK: "off" };
		(s as unknown as { version: string }).version = "0.5.6-nightly.20261111.1";
		const nightly = await s.get();
		expect(nightly.updateChannel?.current).toBe("stable");
		expect(nightly.updateChannel?.nightlyBuild).toBe(true);
	});
});

describe("AboutService refresh per channel", () => {
	it("a nightly request while a stable refresh is pending gets a nightly answer, not the stable one", async () => {
		let releaseStable: () => void = () => {};
		const stableHeld = new Promise<void>((r) => {
			releaseStable = r;
		});
		const fetchImpl = (async (url: string) => {
			if (String(url).includes("api.github.com"))
				return Response.json([
					{ tag_name: "v99.0.0", draft: false, assets: [{ name: "SHA256SUMS" }] },
					{ tag_name: "v99.0.1-nightly.20261111.1", draft: false, assets: [{ name: "SHA256SUMS" }] },
				]);
			await stableHeld;
			return String(url).endsWith("/SHA256SUMS")
				? new Response(null, { status: 302 })
				: new Response(null, { status: 302, headers: { location: TAG } });
		}) as unknown as typeof fetch;
		const s = new AboutService();
		s.env = {};
		s.fetchImpl = fetchImpl;
		s.now = () => 1_000_000;
		const stable = s.get();
		writeFileSync(join(workspace, "config/channel.json"), JSON.stringify({ channel: "nightly" }));
		const nightly = s.get();
		releaseStable();
		expect((await stable).update.latest).toBe("99.0.0");
		const n = await nightly;
		expect(n.updateChannel?.current).toBe("nightly");
		expect(n.update.latest).toBe("99.0.1-nightly.20261111.1");
	});
});

describe("latestBackup", () => {
	it("returns the newest backup by timestamp, or null", () => {
		expect(latestBackup(workspace)).toBe(null);
		const dir = join(workspace, "data", "backups");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "prismalens.20260301_z-20260401_y.1000.db"), "");
		writeFileSync(join(dir, "prismalens.20260101_a-20260201_b.2000.db"), "");
		expect(latestBackup(workspace)).toBe("prismalens.20260101_a-20260201_b.2000.db");
	});
});

it("reports the trimmed update feed and treats blank or absent values as unset", async () => {
 expect((await about({ PRISMALENS_UPDATE_CHECK: "off", PRISMALENS_UPDATE_FEED: "  https://example.test/updates  " }, github(false))).update.feed).toBe("https://example.test/updates");
 expect((await about({ PRISMALENS_UPDATE_CHECK: "off", PRISMALENS_UPDATE_FEED: "  " }, github(false))).update.feed).toBe(null);
 expect((await about({ PRISMALENS_UPDATE_CHECK: "off" }, github(false))).update.feed).toBe(null);
});
