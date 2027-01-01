// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { openTestHome } from "../../../../../vitest.home.fixture.mjs";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { armForcedExitOnSecondSignal, restartExitCode } from "../config/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { AgentInstallService } from "../../agents/harness/agent-install.service.js";
import type { ManagedAgentsService } from "../../agents/harness/managed-agents.service.js";
import { AdmissionService } from "../../bootstrap/lifecycle/admission.service.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { Logger } from "../logger/index.js";
import { AboutService } from "./about.service.js";
import { UpdateRefused, UpdateService } from "./update.service.js";
import { startHandoff } from "./update-handoff.js";
import { startService, stopService } from "../../../test/support/running.js";

const NEXT = "99.0.0";
const CURRENT = resolveServiceVersion();

let root: string;
let workspace: string;
let dataDir: string;
let saved: NodeJS.ProcessEnv;
beforeEach(() => {
	saved = { ...process.env };
	root = mkdtempSync(join(tmpdir(), "pl-update-"));
	openWorkspace(root);
});
function openWorkspace(dir: string) {
	workspace = dir;
	dataDir = join(workspace, "prismalens");
	mkdirSync(workspace, { recursive: true });
	openTestHome(workspace);
	mkdirSync(join(workspace, "config"), { recursive: true });
	mkdirSync(join(workspace, "cache/update"), { recursive: true });
	mkdirSync(join(workspace, "state/update"), { recursive: true });
	// A fresh cache that already knows NEXT, so nothing asks GitHub.
	writeFileSync(
		join(workspace, "cache/update/check.json"),
		JSON.stringify({ checkedAt: Date.now(), latest: NEXT }),
	);
	writeFileSync(
		join(workspace, "cache/update/release-notes.json"),
		JSON.stringify({ version: NEXT, notes: "## New", publishedAt: "2026-11-01T00:00:00Z", fetchedAt: Date.now() }),
	);
}
afterEach(() => {
	process.env = saved;
	rmSync(root, { recursive: true, force: true });
	vi.useRealTimers();
});

/** A fake Prisma with the settings table and a running-run count. */
function fakePrisma(running: () => number) {
	const settings = new Map<string, string>();
	/** What successive `update.prefs` reads answer, as saves landing between them would; the last one stays. */
	const prefsReads: string[] = [];
	return {
		settings,
		prefsReads,
		prisma: {
			setting: {
				findUnique: async ({ where }: { where: { key: string } }) => {
					if (where.key === "update.prefs" && prefsReads.length > 0)
						return { value: prefsReads.length > 1 ? prefsReads.shift() : prefsReads[0] };
					return settings.has(where.key) ? { value: settings.get(where.key) } : null;
				},
				upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
					settings.set(where.key, create.value);
				},
			},
			thread: { count: async () => running() },
		} as unknown as PrismaService,
	};
}

/** An installer child that prints the real script's steps, then exits with `code`. */
function fakeInstaller(code: number, onRun?: () => void, version = NEXT) {
	return vi.fn(() => {
		const child = new EventEmitter() as EventEmitter & {
			stdout: PassThrough;
			stderr: PassThrough;
			kill: () => void;
			unref: () => void;
		};
		child.stdout = new PassThrough();
		child.stderr = new PassThrough();
		child.kill = () => {};
		child.unref = () => {};
		setImmediate(() => {
			child.stderr.write("› Verifying 40 MB against SHA256SUMS\n");
			child.stderr.write(`› Installing to ${dataDir}/runtime/${NEXT}\n`);
			if (code === 0) {
				const bin = join(dataDir, "runtime", version, "bin");
				mkdirSync(bin, { recursive: true });
				for (const name of ["pl", "pl.cmd"]) writeFileSync(join(bin, name), "");
			} else child.stderr.write("✗ Checksum mismatch; nothing was installed\n");
			onRun?.();
			child.emit("exit", code);
			child.emit("close", code);
		});
		return child;
	});
}

function service(opts: {
	channel?: "installer" | "npm";
	running?: () => number;
	spawn?: ReturnType<typeof fakeInstaller>;
	systemdRun?: ReturnType<typeof fakeInstaller>;
	build?: string | null;
	env?: NodeJS.ProcessEnv;
	agents?: Pick<AgentInstallService, "refresh" | "sweep">;
	managed?: Pick<ManagedAgentsService, "applyWhenIdle">;
}) {
	const { prisma, settings, prefsReads } = fakePrisma(opts.running ?? (() => 0));
	const admission = new AdmissionService();
	const drain = vi.fn();
	admission.attach({ drain, running: () => 0 });
	const about = new AboutService();
	about.build = opts.build === undefined ? "abc1234" : opts.build;
	const env: NodeJS.ProcessEnv = {
		...(opts.channel === "npm" ? {} : { PRISMALENS_INSTALL: "standalone" }),
		LOCALAPPDATA: workspace,
		XDG_DATA_HOME: workspace,
		PRISMALENS_PORT: "3999",
		...opts.env,
	};
	about.env = env;
	const s = new UpdateService(prisma, about, admission, opts.agents as AgentInstallService | undefined, opts.managed as ManagedAgentsService | undefined);
	s.env = env;
	s.shutdown = vi.fn();
	const handoff = vi.fn(() => ({ unref() {} }));
	const systemdRun = opts.systemdRun ?? fakeInstaller(0);
	const installer = opts.spawn ?? fakeInstaller(0);
	s.spawnImpl = ((file: string, ...rest: unknown[]) =>
		file.startsWith("system")
			? (systemdRun as (...a: unknown[]) => unknown)(file, ...rest)
			: file === process.execPath
			? (handoff as (...a: unknown[]) => unknown)(file, ...rest)
			: (installer as (...a: unknown[]) => unknown)(file, ...rest)) as never;
	return { s, about, admission, drain, handoff, installer, settings, prefsReads };
}

// The install waits only on the fake installer's setImmediate, so one fake tick ends it.
// vi.waitFor would poll on a real 50 ms timer.
async function settled(s: UpdateService) {
	await vi.advanceTimersByTimeAsync(1);
	expect(["restarting", "failed"]).toContain(s.getStatus().phase);
	return s.getStatus();
}

function pauseDiscovery(about: AboutService) {
	let signalChecking = () => {};
	let resume = () => {};
	const checking = new Promise<void>((resolve) => { signalChecking = resolve; });
	const paused = new Promise<void>((resolve) => { resume = resolve; });
	const get = about.get.bind(about);
	vi.spyOn(about, "get").mockImplementationOnce(async (options) => {
		const result = await get(options);
		signalChecking();
		await paused;
		return result;
	});
	return { checking, resume: () => resume() };
}

describe("UpdateService.install refusals", () => {
	it("refuses a paired device with FORBIDDEN", async () => {
		const { s } = service({});
		await expect(s.install(NEXT, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	it("refuses a copy that isn't the installer's", async () => {
		const { s } = service({ channel: "npm" });
		const about = await s.aboutFor(true);
		expect(about.update.install).toEqual({ available: false, blockedBy: "not_installer" });
		await expect(s.install(NEXT, true)).rejects.toBeInstanceOf(UpdateRefused);
	});

	it("asks how to treat running turns before installing, and counts them on About", async () => {
		const { s, installer } = service({ running: () => 1 });
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true, liveTurns: 1 });
		await expect(s.install(NEXT, true)).rejects.toMatchObject({
			code: "CONFLICT",
			message: "1 turn is running. Installing now stops them; each can continue once after the restart.",
		});
		expect(installer).not.toHaveBeenCalled();
	});

	it("asks again when a run starts during update discovery", async () => {
		let running = 0;
		const { s, about, installer } = service({ running: () => running });
		const discovery = pauseDiscovery(about);
		const attempt = s.install(NEXT, true);
		await discovery.checking;
		running = 1;
		discovery.resume();
		await expect(attempt).rejects.toMatchObject({
			code: "CONFLICT",
			message: "1 turn is running. Installing now stops them; each can continue once after the restart.",
		});
		expect(installer).not.toHaveBeenCalled();
	});

	it("refuses an offer from the channel the operator switched away from during discovery", async () => {
		const { s, about, installer } = service({});
		const discovery = pauseDiscovery(about);
		const attempt = s.install(NEXT, true);
		await discovery.checking;
		writeFileSync(join(workspace, "config/channel.json"), '{"channel":"nightly"}\n');
		discovery.resume();
		await expect(attempt).rejects.toMatchObject({
			code: "CONFLICT",
			message: "The update channel changed during the check. Check again before installing.",
		});
		expect(installer).not.toHaveBeenCalled();
	});

	it("refuses a version other than the one the check found", async () => {
		const { s } = service({});
		await expect(s.install("98.0.0", true)).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("refuses when the About toggle turned checks off", async () => {
		const { s } = service({});
		await s.setPrefs({ checkForUpdates: false }, true);
		await expect(s.install(NEXT, true)).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(s.setPrefs({ autoInstall: "idle" }, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	it.each([
		["PRISMALENS_UPDATE_CHECK", "off"],
		["DO_NOT_TRACK", "1"],
	])("%s=%s: About blocks the install as disabled and install refuses with CONFLICT, running no installer", async (name, value) => {
		const { s, installer } = service({});
		// About reads the same env object.
		s.env[name] = value;
		expect((await s.aboutFor(true)).update.install).toEqual({ available: false, blockedBy: "disabled" });
		const refused = await s.install(NEXT, true).catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(UpdateRefused);
		expect(refused).toMatchObject({ code: "CONFLICT", message: "Update checks are off." });
		expect(installer).not.toHaveBeenCalled();
	});
});

describe("UpdateService.install", () => {
	it("drains, walks the phases, hands off and asks for a restart exit", async () => {
		const { s, admission, drain, handoff } = service({});
		const first = await s.install(NEXT, true);
		expect(first).toMatchObject({ phase: "downloading", version: NEXT, draining: true });
		expect(drain).toHaveBeenCalledWith(true);
		const end = await settled(s);
		expect(end.phase).toBe("restarting");
		expect(admission.draining).toBe(true);
		expect(handoff).toHaveBeenCalledOnce();
		const cfg = JSON.parse(readFileSync(join(workspace, "state/update/handoff.json"), "utf8"));
		expect(cfg).toMatchObject({ from: CURRENT, to: NEXT, mode: "terminal", pid: process.pid });
		expect(cfg.upArgs).toContain("--no-open");
		expect(cfg.healthUrl).toBe("http://127.0.0.1:3999/api/instance");
		expect(restartExitCode()).toBe(0);
		expect(s.shutdown).toHaveBeenCalledOnce();
	});

	it("restores admission and keeps running when the installer fails", async () => {
		const { s, admission, drain } = service({ spawn: fakeInstaller(1) });
		await s.install(NEXT, true);
		const end = await settled(s);
		expect(end).toMatchObject({ phase: "failed", draining: false });
		expect(end.error).toContain("Checksum mismatch");
		expect(end.upgradeCommand).toMatch(/install.(sh|ps1)/);
		expect(admission.draining).toBe(false);
		expect(drain).toHaveBeenLastCalledWith(false);
		expect(s.shutdown).not.toHaveBeenCalled();
	});

	it("aborts when a run went live during the install, and restores admission", async () => {
		let live = 0;
		const { s, admission, handoff } = service({
			running: () => live,
			spawn: fakeInstaller(0, () => {
				live = 1;
			}),
		});
		await s.install(NEXT, true);
		const end = await settled(s);
		expect(end.phase).toBe("failed");
		expect(end.error).toContain("A run started during the install");
		expect(admission.draining).toBe(false);
		expect(handoff).not.toHaveBeenCalled();
		expect(s.shutdown).not.toHaveBeenCalled();
	});

	it("reports a handoff that failed after the old process exited", () => {
		const { s } = service({});
		writeFileSync(
			join(workspace, "state/update/result.json"),
			JSON.stringify({ from: CURRENT, to: NEXT, result: "failed", reason: "it never answered", at: "x" }),
		);
		expect(s.getStatus()).toMatchObject({ phase: "failed", version: NEXT, error: "it never answered" });
	});
});

describe("UpdateService.install with turns running", () => {
	const RUNNING_WORDS = (n: number) =>
		`${n === 1 ? "1 turn is" : `${n} turns are`} running. Installing now stops them; each can continue once after the restart.`;

	it("reports liveTurns on About with turns running and a bare available with none", async () => {
		let running = 2;
		const { s } = service({ running: () => running });
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true, liveTurns: 2 });
		running = 0;
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true });
	});

	it("refuses with no choice in the plural, naming the count, and starts no installer", async () => {
		const { s, installer } = service({ running: () => 2 });
		await expect(s.install(NEXT, true)).rejects.toMatchObject({ code: "CONFLICT", message: RUNNING_WORDS(2) });
		expect(installer).not.toHaveBeenCalled();
	});

	it("holds an Install when idle, then installs on the very next tick once the runs end, without 15 quiet minutes or Install when idle on", async () => {
		let running = 1;
		const { s, installer } = service({ running: () => running });
		await s.install(NEXT, true, "idle");
		expect(installer).not.toHaveBeenCalled();
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true, liveTurns: 1, idleFor: NEXT });
		expect((await s.prefs()).autoInstall).toBe("notify");
		expect(await s.autoInstallTick()).toBe(false);
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
		running = 0;
		expect(await s.autoInstallTick()).toBe(true);
		expect(installer).toHaveBeenCalledOnce();
		expect(s.getStatus()).toMatchObject({ phase: "downloading", version: NEXT });
		await settled(s);
		expect((await s.aboutFor(true)).update.install).toEqual({ available: false, blockedBy: "busy" });
	});

	it("drops the hold and installs nothing when the offered latest is no longer the held version", async () => {
		let running = 1;
		const { s, installer } = service({ running: () => running });
		await s.install(NEXT, true, "idle");
		writeFileSync(
			join(workspace, "cache/update/check.json"),
			JSON.stringify({ checkedAt: Date.now(), latest: "99.1.0" }),
		);
		running = 0;
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true });
	});

	it("Stop them and install starts at once and does not abort for the runs still live after the installer", async () => {
		const { s, installer, handoff } = service({ running: () => 1 });
		const first = await s.install(NEXT, true, "stop");
		expect(first).toMatchObject({ phase: "downloading", version: NEXT });
		expect(installer).toHaveBeenCalledOnce();
		const end = await settled(s);
		expect(end).toMatchObject({ phase: "restarting", version: NEXT });
		expect(end.error).toBeUndefined();
		expect(handoff).toHaveBeenCalledOnce();
		expect(s.shutdown).toHaveBeenCalledOnce();
	});

	it("ignores whenBusy with nothing running and installs as before", async () => {
		const { s, installer } = service({ running: () => 0 });
		expect(await s.install(NEXT, true, "idle")).toMatchObject({ phase: "downloading", version: NEXT });
		expect(installer).toHaveBeenCalledOnce();
		expect((await settled(s)).phase).toBe("restarting");
		const second = service({ running: () => 0 });
		expect(await second.s.install(NEXT, true, "stop")).toMatchObject({ phase: "downloading", version: NEXT });
		expect(second.installer).toHaveBeenCalledOnce();
		expect((await settled(second.s)).phase).toBe("restarting");
	});

	it("still aborts for a run that started during an ordinary install with nothing running", async () => {
		let live = 0;
		const { s, handoff } = service({
			running: () => live,
			spawn: fakeInstaller(0, () => {
				live = 1;
			}),
		});
		await s.install(NEXT, true, "stop");
		const end = await settled(s);
		expect(end.phase).toBe("failed");
		expect(end.error).toContain("A run started during the install");
		expect(handoff).not.toHaveBeenCalled();
	});
});

describe("About with the update controls", () => {
	it("adds the notes, the install verdict and the preferences, defaulting to notify", async () => {
		const { s } = service({});
		const about = await s.aboutFor(true);
		expect(about.update).toMatchObject({
			latest: NEXT,
			available: true,
			notes: "## New",
			publishedAt: "2026-11-01T00:00:00Z",
			install: { available: true },
		});
		expect(about.autoInstall).toBe("notify");
		expect(about.checkForUpdates).toBe(true);
		expect(about.runtime?.node).toBe(process.version);
		expect(about.runtime?.platform).toBe(process.platform);
		expect(about.logsDir).toBe(join(workspace, "logs"));
		expect((await s.aboutFor(false)).update.install).toEqual({ available: false, blockedBy: "not_host" });
	});

	it("stops reporting a release once Check for updates is off", async () => {
		const { s } = service({});
		const about = await s.setPrefs({ checkForUpdates: false }, true);
		expect(about.update.available).toBe(false);
		expect(about.checkForUpdates).toBe(false);
	});

	it("writes the channel preference on npm install when channel nightly requested and returns updated About from the nightly cache", async () => {
		const { s } = service({ channel: "npm" });
		// A fresh nightly answer, so the save never asks npm or GitHub; a fetch would throw.
		writeFileSync(
			join(workspace, "cache/update/check.json"),
			JSON.stringify({ checkedAt: Date.now(), latest: "99.0.0-nightly.20261111.1", channel: "nightly" }),
		);
		s.fetchImpl = (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch;
		const about = await s.setPrefs({ channel: "nightly" }, true);
		const file = JSON.parse(
			readFileSync(join(workspace, "config/channel.json"), "utf8"),
		);
		expect(file).toEqual({ channel: "nightly" });
		expect(about.updateChannel?.current).toBe("nightly");
		expect(about.update.latest).toBe("99.0.0-nightly.20261111.1");
		expect(about.update.available).toBe(true);
	});

	it("status names the in-app nightly switch once the channel is nightly", async () => {
		const { s } = service({ channel: "npm" });
		writeFileSync(join(workspace, "config/channel.json"), '{"channel":"nightly"}\n');
		expect(s.getStatus().upgradeCommand).toBe("pl upgrade --channel nightly");
	});

 it("saves nightly for the installer and uses the nightly archive from its update check", async () => {
  const nightly = "99.0.0-nightly.20261207.1";
  const { s, installer } = service({ spawn: fakeInstaller(0, undefined, nightly) });
  writeFileSync(join(workspace, "cache/update/check.json"), JSON.stringify({
   checkedAt: Date.now(), latest: "99.0.0-nightly.20261207.1", channel: "nightly",
  }));
  const about = await s.setPrefs({ channel: "nightly" }, true);
  expect(JSON.parse(readFileSync(join(workspace, "config/channel.json"), "utf8"))).toEqual({ channel: "nightly" });
  expect(about.updateChannel?.current).toBe("nightly");
  expect(about.update.latest).toBe("99.0.0-nightly.20261207.1");
  expect(about.update.available).toBe(true);
  expect(s.getStatus().upgradeCommand).toBe("pl upgrade --channel nightly");
  await s.install(nightly, true);
  await settled(s);
  expect(installer).toHaveBeenCalledExactlyOnceWith(
   expect.any(String),
   expect.arrayContaining([expect.stringContaining(nightly)]),
   expect.objectContaining({ env: expect.objectContaining({ PRISMALENS_VERSION: nightly }) }),
  );
  expect(s.getStatus()).toMatchObject({ phase: "restarting", version: nightly });
 });

	it("refuses setPrefs with FORBIDDEN when host is false", async () => {
		const { s } = service({});
		await expect(s.setPrefs({ channel: "stable" }, false)).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
	});
});

describe("UpdateService in a backend the app spawned (#1239)", () => {
	const spawned = (owner?: string) =>
		service({
			env: { PRISMALENS_RUN_MODE: "electron", PRISMALENS_APP_OWNER: owner },
		});

	it("writes the nightly channel for a native-nsis app", async () => {
		const { s } = spawned("native-nsis");
		// A fresh nightly answer, so the save asks GitHub nothing.
		writeFileSync(
			join(workspace, "cache/update/check.json"),
			JSON.stringify({
				checkedAt: Date.now(),
				latest: "99.0.0-nightly.20991111.1",
				channel: "nightly",
			}),
		);
		s.fetchImpl = (() => {
			throw new Error("no network in this test");
		}) as unknown as typeof fetch;
		const about = await s.setPrefs({ channel: "nightly" }, true);
		expect(
			readFileSync(join(workspace, "config/channel.json"), "utf8"),
		).toBe('{"channel":"nightly"}\n');
		expect(about.updateChannel?.current).toBe("nightly");
		expect(about.updateChannel?.nightlyBlockedBy).toBe(null);
	});

	it.each([undefined, "garbage"])(
		"refuses nightly with the unknown owner's text when the app passed %s, and writes no file",
		async (owner) => {
			const { s } = spawned(owner);
			await expect(
				s.setPrefs({ channel: "nightly" }, true),
			).rejects.toMatchObject({
				code: "BAD_REQUEST",
				message:
					"PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
			});
			expect(() =>
				readFileSync(join(workspace, "config/channel.json"), "utf8"),
			).toThrow(/ENOENT/);
		},
	);

	it("never installs itself: not_installer, refused on request and by the idle timer", async () => {
		const { s, installer } = spawned("installer");
		expect((await s.aboutFor(true)).update.install).toEqual({
			available: false,
			blockedBy: "not_installer",
		});
		await expect(s.install(NEXT, true)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await s.setPrefs({ autoInstall: "idle" }, true);
		s.now = () => Date.now() + 16 * 60_000;
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
	});
});

describe("autoInstallTick", () => {
	it("honors Notify only when it is saved during update discovery", async () => {
		const { s, about, installer } = service({});
		await s.setPrefs({ autoInstall: "idle" }, true);
		s.now = () => Date.now() + 16 * 60_000;
		const discovery = pauseDiscovery(about);
		const attempt = s.autoInstallTick();
		await discovery.checking;
		await s.setPrefs({ autoInstall: "notify" }, true);
		discovery.resume();
		expect(await attempt).toBe(false);
		expect(installer).not.toHaveBeenCalled();
	});

	it("never installs when idle as the main process of someone's own systemd unit", async () => {
		const { s, installer } = service({ env: { SYSTEMD_EXEC_PID: String(process.pid) } });
		s.platform = "linux";
		await s.setPrefs({ autoInstall: "idle" }, true);
		s.now = () => Date.now() + 16 * 60_000;
		expect(await s.autoInstallTick()).toBe(false);
		s.env.SYSTEMD_EXEC_PID = undefined;
		expect(await s.autoInstallTick()).toBe(true);
		expect(installer).toHaveBeenCalledTimes(1);
	});

	it("checks for and installs an idle update without a browser or a cached release", async () => {
		const { s, about, installer, settings } = service({});
		settings.set("update.prefs", JSON.stringify({ autoInstall: "idle", checkForUpdates: true }));
		writeFileSync(join(workspace, "cache/update/check.json"), "{}");
		const fetchVersions = vi.fn<typeof fetch>(async (url) =>
			String(url).endsWith("/SHA256SUMS")
				? new Response(null, { status: 302 })
				: new Response(null, {
					status: 302,
					headers: { location: `https://github.com/prismalens/prismalens/releases/tag/v${NEXT}` },
				}),
		);
		about.fetchImpl = fetchVersions;
		s.now = () => Date.now() + 16 * 60_000;
		expect(await s.autoInstallTick()).toBe(true);
		expect(fetchVersions.mock.calls.map(([url]) => String(url))).toEqual([
			"https://github.com/prismalens/prismalens/releases/latest",
			`https://github.com/prismalens/prismalens/releases/download/v${NEXT}/SHA256SUMS`,
		]);
		expect(installer).toHaveBeenCalledOnce();
		await settled(s);
		expect(s.getStatus()).toMatchObject({ phase: "restarting", version: NEXT });
	});

	it("installs only with Install when idle on, and after 15 quiet minutes", async () => {
		const { s, installer } = service({});
		let now = Date.now();
		s.now = () => now;
		expect(await s.autoInstallTick()).toBe(false);
		await s.setPrefs({ autoInstall: "idle" }, true);
		expect(await s.autoInstallTick()).toBe(false);
		now += 16 * 60_000;
		expect(await s.autoInstallTick()).toBe(true);
		expect(installer).toHaveBeenCalledOnce();
		await settled(s);
	});

	it("never installs on its own from a copy with no build stamp", async () => {
		const { s, installer } = service({ build: null });
		await s.setPrefs({ autoInstall: "idle" }, true);
		const now = Date.now() + 16 * 60_000;
		s.now = () => now;
		expect(await s.autoInstallTick()).toBe(false);
		expect(s.getStatus().phase).toBe("idle");
		expect(installer).not.toHaveBeenCalled();
	});

	it("restarts the quiet window whenever a run is live", async () => {
		let live = 1;
		const { s } = service({ running: () => live });
		await s.setPrefs({ autoInstall: "idle" }, true);
		let now = Date.now() + 60 * 60_000;
		s.now = () => now;
		expect(await s.autoInstallTick()).toBe(false);
		live = 0;
		now += 5 * 60_000;
		expect(await s.autoInstallTick()).toBe(false);
	});
});

describe("autoInstallTick and managed agent releases", () => {
	const notify = '{"autoInstall":"notify","checkForUpdates":true}';
	const checksOff = '{"autoInstall":"idle","checkForUpdates":false}';

	function withAgents(refresh: () => Promise<void>, running = 0) {
		const agents = { refresh: vi.fn(refresh), sweep: vi.fn(async () => {}) };
		const made = service({ agents, running: () => running });
		const noNetwork = vi.fn<typeof fetch>(async () => {
			throw new Error("no network in this test");
		});
		made.s.fetchImpl = noNetwork;
		made.about.fetchImpl = noNetwork;
		return { ...made, ...agents };
	}

	it("sweeps old agent files hourly even when network checks are off", async () => {
		const installs = new AgentInstallService({ home: workspace, qualify: async () => {} });
		const refresh = vi.fn(async () => {});
		let pending = Promise.resolve();
		const { s, settings } = service({
			agents: {
				refresh,
				sweep: () => {
					pending = installs.sweep();
					return pending;
				},
			},
		});
		settings.set("update.prefs", checksOff);
		const dir = join(workspace, "tmp");
		const age = (name: string) => {
			const path = join(dir, name);
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, "download"), "partial");
			utimesSync(path, 1, 1);
		};
		age("agents-first");
		age("keep");
		let now = s.now() + 3_600_000;
		s.now = () => now;
		const remaining = async () => {
			await s.autoInstallTick();
			await pending;
			return readdirSync(dir).sort();
		};
		expect(await remaining()).toEqual(["keep"]);
		age("agents-next");
		now += 3_599_999;
		expect(await remaining()).toEqual(["agents-next", "keep"]);
		now += 1;
		expect(await remaining()).toEqual(["keep"]);
		expect(refresh.mock.calls).toEqual([]);
	});

	it.each([
		["with auto-install off", 0],
		["with auto-install off and a run live", 1],
	])("refreshes agent releases once on each tick %s", async (_name, running) => {
		const { s, refresh, settings, installer } = withAgents(async () => {}, running);
		settings.set("update.prefs", notify);
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[], []]);
		expect(installer).not.toHaveBeenCalled();
	});

	it("refreshes agent releases during live work with Install when idle on", async () => {
		const { s, refresh, settings, installer } = withAgents(async () => {}, 1);
		settings.set("update.prefs", '{"autoInstall":"idle","checkForUpdates":true}');
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
		expect(installer).not.toHaveBeenCalled();
	});

	it("stops refreshing agent releases once the saved prefs turn checks off", async () => {
		const { s, refresh, settings } = withAgents(async () => {});
		settings.set("update.prefs", notify);
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
		settings.set("update.prefs", checksOff);
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
	});

	it.each([
		["PRISMALENS_UPDATE_CHECK", "off"],
		["DO_NOT_TRACK", "1"],
	])("stops refreshing agent releases under %s=%s", async (name, value) => {
		const { s, refresh, settings } = withAgents(async () => {});
		settings.set("update.prefs", notify);
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
		s.env[name] = value;
		expect(await s.autoInstallTick()).toBe(false);
		expect(refresh.mock.calls).toEqual([[]]);
	});

	it("skips refresh and restarts the quiet window when reading preferences fails during live work", async () => {
		let live = 1;
		const refresh = vi.fn(async () => {});
		const { s, installer } = service({ agents: { refresh, sweep: async () => {} }, running: () => live });
		await s.setPrefs({ autoInstall: "idle" }, true);
		let now = Date.now() + 60 * 60_000;
		s.now = () => now;
		vi.spyOn(s, "prefs").mockRejectedValueOnce(new Error("database unavailable"));
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		try {
			await expect(s.autoInstallTick()).resolves.toBe(false);
			expect(refresh.mock.calls).toEqual([]);
			expect(warn.mock.calls).toEqual([["Could not read update preferences: Error: database unavailable"]]);
			live = 0;
			now += 5 * 60_000;
			expect(await s.autoInstallTick()).toBe(false);
			expect(installer).not.toHaveBeenCalled();
			expect(refresh.mock.calls).toEqual([[]]);
			now += 11 * 60_000;
			expect(await s.autoInstallTick()).toBe(true);
			await settled(s);
		} finally {
			warn.mockRestore();
		}
	});

	it("resolves false when the agent refresh rejects, and tries again next tick", async () => {
		const { s, refresh, settings } = withAgents(async () => {
			throw new Error("agent channels unreachable");
		});
		settings.set("update.prefs", notify);
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		try {
			await expect(s.autoInstallTick()).resolves.toBe(false);
			await expect(s.autoInstallTick()).resolves.toBe(false);
			expect(refresh.mock.calls).toEqual([[], []]);
			expect(warn.mock.calls).toEqual([
				["Could not refresh agent updates: Error: agent channels unreachable"],
				["Could not refresh agent updates: Error: agent channels unreachable"],
			]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("autoInstallTick applies managed agent updates", () => {
	const idle = '{"autoInstall":"idle","checkForUpdates":true}';
	const notify = '{"autoInstall":"notify","checkForUpdates":true}';
	const checksOff = '{"autoInstall":"idle","checkForUpdates":false}';

	function withManaged(
		applyWhenIdle: (stillWanted?: () => Promise<boolean>) => Promise<string[]>,
		running = 0,
	) {
		const managed = { applyWhenIdle: vi.fn(applyWhenIdle) };
		const made = service({ managed, running: () => running });
		const noNetwork = vi.fn<typeof fetch>(async () => {
			throw new Error("no network in this test");
		});
		made.s.fetchImpl = noNetwork;
		made.about.fetchImpl = noNetwork;
		return { ...made, managed };
	}

	it.each([
		["no run is live", 0],
		["a run is live", 1],
	])("calls applyWhenIdle once per tick with Install when idle and checks on while %s", async (_name, running) => {
		const { s, settings, managed } = withManaged(async () => [], running);
		settings.set("update.prefs", idle);
		await s.autoInstallTick();
		expect(managed.applyWhenIdle.mock.calls).toEqual([[expect.any(Function)]]);
		await s.autoInstallTick();
		expect(managed.applyWhenIdle.mock.calls).toEqual([
			[expect.any(Function)],
			[expect.any(Function)],
		]);
	});

	it.each([
		["Notify me", notify],
		["update checks off", checksOff],
	])("never calls applyWhenIdle with %s", async (_name, prefs) => {
		const { s, settings, managed } = withManaged(async () => []);
		settings.set("update.prefs", prefs);
		await s.autoInstallTick();
		await s.autoInstallTick();
		expect(managed.applyWhenIdle.mock.calls).toEqual([]);
	});

	it.each([
		["Notify me", notify, false],
		["update checks off", checksOff, false],
		["Install when idle still", idle, true],
	])("asks before each start whether agent updates are still wanted: %s saved meanwhile gives %s", async (_name, saved, wanted) => {
		const { s, settings, managed } = withManaged(async () => []);
		settings.set("update.prefs", idle);
		await s.autoInstallTick();
		const stillWanted = managed.applyWhenIdle.mock.calls[0]?.[0];
		settings.set("update.prefs", saved);
		expect(await stillWanted?.()).toBe(wanted);
	});

	it("logs a rejected applyWhenIdle and still resolves false", async () => {
		const { s, settings, managed } = withManaged(async () => {
			throw new Error("agent store locked");
		}, 1);
		settings.set("update.prefs", idle);
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		try {
			await expect(s.autoInstallTick()).resolves.toBe(false);
			await vi.waitFor(() =>
				expect(warn.mock.calls).toEqual([["Could not apply agent updates: Error: agent store locked"]]),
			);
			expect(managed.applyWhenIdle.mock.calls).toEqual([[expect.any(Function)]]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("one prefs snapshot per decision", () => {
	const idleChecksOff = '{"autoInstall":"idle","checkForUpdates":false}';
	const notifyChecksOn = '{"autoInstall":"notify","checkForUpdates":true}';
	const idleChecksOn = '{"autoInstall":"idle","checkForUpdates":true}';
	const notifyChecksOff = '{"autoInstall":"notify","checkForUpdates":false}';

	/** Everything but the preferences allows an automatic install. */
	function quietInstallerCopy() {
		const made = service({});
		const now = Date.now() + 16 * 60_000;
		made.s.now = () => now;
		return made;
	}

	it("autoInstallTick returns false and starts no installer when neither the stored prefs nor the save landing mid-tick allows one", async () => {
		const { s, installer, prefsReads } = quietInstallerCopy();
		prefsReads.push(idleChecksOff, notifyChecksOn);
		expect(await s.autoInstallTick()).toBe(false);
		expect(s.getStatus().phase).toBe("idle");
		expect(installer).not.toHaveBeenCalled();
	});

	it("autoInstallTick starts no installer when a save disables checks mid-tick", async () => {
		const { s, installer, prefsReads } = quietInstallerCopy();
		prefsReads.push(idleChecksOn, idleChecksOff);
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
	});

	it.each([
		["PRISMALENS_UPDATE_CHECK", "off"],
		["DO_NOT_TRACK", "1"],
	])("autoInstallTick returns false and starts no installer under %s=%s though the stored prefs allow one", async (name, value) => {
		const { s, installer, prefsReads } = quietInstallerCopy();
		s.env[name] = value;
		prefsReads.push(idleChecksOn);
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
	});

	it("About reports checks off and the install disabled from one snapshot when a save turns checks on mid-read", async () => {
		const { s, prefsReads } = service({});
		prefsReads.push(idleChecksOff, notifyChecksOn);
		const about = await s.aboutFor(true);
		expect(about.checkForUpdates).toBe(false);
		expect(about.autoInstall).toBe("idle");
		expect(about.update.install).toEqual({ available: false, blockedBy: "disabled" });
	});

	it("About reports checks on and the install available from one snapshot when a save turns checks off mid-read", async () => {
		const { s, prefsReads } = service({});
		prefsReads.push(idleChecksOn, notifyChecksOff);
		const about = await s.aboutFor(true);
		expect(about.checkForUpdates).toBe(true);
		expect(about.autoInstall).toBe("idle");
		expect(about.update.install).toEqual({ available: true });
	});
});

describe("UpdateService edges", () => {
	it("runs the auto-install check on a timer and stops it on shutdown", async () => {
		vi.useFakeTimers();
		const { s } = service({});
		const tick = vi.spyOn(s, "autoInstallTick").mockResolvedValue(false);
		void startService(s);
		vi.advanceTimersByTime(61_000);
		expect(tick).toHaveBeenCalledOnce();
		await stopService(s);
		vi.advanceTimersByTime(120_000);
		expect(tick).toHaveBeenCalledOnce();
	});

	it("fails cleanly when the installer can't start or errors", async () => {
		const throws = vi.fn(() => {
			throw new Error("EACCES");
		});
		const a = service({ spawn: throws as never });
		await a.s.install(NEXT, true);
		expect((await settled(a.s)).error).toContain("Couldn't run the installer: EACCES");

		const erroring = vi.fn(() => {
			const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void };
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.kill = () => {};
			setImmediate(() => child.emit("error", new Error("spawn powershell ENOENT")));
			return child;
		});
		const b = service({ spawn: erroring as never });
		await b.s.install(NEXT, true);
		expect((await settled(b.s)).error).toContain("spawn powershell ENOENT");
		expect(b.admission.draining).toBe(false);
	});

	it("fails when the installer exits 0 but the runtime isn't there", async () => {
		const quiet = vi.fn(() => {
			const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void };
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.kill = () => {};
			setImmediate(() => child.emit("exit", 0));
			return child;
		});
		const { s } = service({ spawn: quiet as never });
		await s.install(NEXT, true);
		expect((await settled(s)).error).toContain("is missing");
	});

	it.each([
		["linux", "systemd"],
		["darwin", "launchd"],
	] as const)("under the installed service on %s, hands off to %s and exits with the code it restarts on", async (platform, mode) => {
		const { s } = service({});
		s.env.PRISMALENS_SERVICE = "1";
		s.platform = platform;
		await s.install(NEXT, true);
		await settled(s);
		const cfg = JSON.parse(readFileSync(join(workspace, "state/update/handoff.json"), "utf8"));
		expect(cfg.mode).toBe(mode);
		expect(restartExitCode()).toBe(75);
	});

	it("a shutdown that never ends still exits with the code the service restarts on", async () => {
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		const disarm = armForcedExitOnSecondSignal(["SIGUSR2"]);
		try {
			const { s } = service({ env: { PRISMALENS_SERVICE: "1" } });
			s.platform = "linux";
			s.shutdown = () => process.emit("SIGUSR2", "SIGUSR2");
			await s.install(NEXT, true);
			expect((await settled(s)).phase).toBe("restarting");
			expect(exit).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(exit.mock.calls).toEqual([[75]]);
		} finally {
			disarm();
			exit.mockRestore();
		}
	});

	it("under systemd, starts the handoff in a unit of its own, which stopping the service doesn't reach", async () => {
		const systemdRun = fakeInstaller(0);
		const { s, handoff } = service({ systemdRun, env: { XDG_CONFIG_HOME: "/home/me/my config" } });
		s.env.PRISMALENS_SERVICE = "1";
		s.platform = "linux";
		await s.install(NEXT, true);
		expect((await settled(s)).phase).toBe("restarting");
		expect(systemdRun.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
			[
				"systemd-run",
				[
					"--user",
					"--collect",
					`--unit=prismalens-update-${process.pid}.service`,
					"--property=Type=exec",
					"--setenv=XDG_CONFIG_HOME=/home/me/my config",
					"--",
					process.execPath,
					s.handoffScript,
					join(workspace, "state/update/handoff.json"),
				],
			],
		]);
		expect(handoff).not.toHaveBeenCalled();
		expect(s.shutdown).toHaveBeenCalledTimes(1);
	});

	it("doesn't install from the app when it is the main process of someone's own systemd unit", async () => {
		const { s, installer } = service({ env: { SYSTEMD_EXEC_PID: String(process.pid) } });
		s.platform = "linux";
		expect((await s.aboutFor(true)).update.install).toEqual({ available: false, blockedBy: "not_installer" });
		const refusal = await s.install(NEXT, true).catch((e: Error) => e.message);
		expect(refusal).toBe(
			`PrismaLens runs in your own systemd unit, which would stop the update partway. Stop the unit, run \`${s.getStatus().upgradeCommand}\`, then start it again.`,
		);
		expect(installer).not.toHaveBeenCalled();
	});

	it("installs from the app in a terminal that a systemd unit opened", async () => {
		const { s } = service({ env: { SYSTEMD_EXEC_PID: String(process.pid + 1), INVOCATION_ID: "abc" } });
		s.platform = "linux";
		expect((await s.aboutFor(true)).update.install).toEqual({ available: true });
		await s.install(NEXT, true);
		expect((await settled(s)).phase).toBe("restarting");
	});

	it("escapes the dollar signs in a workspace path, which systemd would expand", async () => {
		openWorkspace(join(root, "pl-$HOME-${PL_UNSET}"));
		const systemdRun = fakeInstaller(0);
		const { s } = service({ systemdRun });
		s.env.PRISMALENS_SERVICE = "1";
		s.platform = "linux";
		await s.install(NEXT, true);
		expect((await settled(s)).phase).toBe("restarting");
		const argv = (systemdRun.mock.calls[0] as unknown as [string, string[]])[1];
		expect(argv.at(-1)).toBe(join(root, "pl-$$HOME-$${PL_UNSET}", "state/update/handoff.json"));
	});

	it("fails and lets runs start again when the handoff's folder can't be created", async () => {
		const { s, admission, handoff } = service({});
		rmSync(join(workspace, "state/update"), { recursive: true });
		writeFileSync(join(workspace, "state/update"), "");
		await s.install(NEXT, true);
		await settled(s);
		expect(s.getStatus()).toMatchObject({ phase: "failed", error: expect.stringMatching(/^Couldn't start the restart: EEXIST/) });
		expect(admission.draining).toBe(false);
		expect(handoff).not.toHaveBeenCalled();
		expect(s.shutdown).not.toHaveBeenCalled();
	});

	it("keeps running, and passes on what systemd said, when systemd refuses to start the handoff", async () => {
		const { s } = service({ systemdRun: fakeInstaller(1) });
		s.env.PRISMALENS_SERVICE = "1";
		s.platform = "linux";
		await s.install(NEXT, true);
		await vi.waitUntil(() => s.getStatus().phase === "failed");
		const status = s.getStatus();
		expect(status.phase).toBe("failed");
		expect(status.error).toBe("Couldn't start the restart: systemd-run exited with code 1: ✗ Checksum mismatch; nothing was installed");
		expect(s.shutdown).not.toHaveBeenCalled();
	});

	it("calls the handoff off when systemd-run doesn't finish, so a late start can't stop the running version", async () => {
		const config = join(workspace, "state/update/handoff.json");
		const calls: { argv: string[]; config: boolean }[] = [];
		const { s } = service({
			systemdRun: vi.fn((file: string, args: string[]) => {
				calls.push({ argv: [file, ...args], config: existsSync(config) });
				const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: () => {} });
				if (file === "systemctl") setImmediate(() => child.emit("close", 0));
				return child;
			}) as never,
		});
		s.env.PRISMALENS_SERVICE = "1";
		s.platform = "linux";
		await s.install(NEXT, true);
		await settled(s);
		await vi.advanceTimersByTimeAsync(30_001);
		await vi.waitUntil(() => s.getStatus().phase === "failed");
		const unit = `prismalens-update-${process.pid}.service`;
		expect(calls.map(({ argv, config }) => ({ argv: argv.slice(0, 3), config }))).toEqual([
			{ argv: ["systemd-run", "--user", "--collect"], config: true },
			{ argv: ["systemctl", "--user", "stop"], config: false },
		]);
		expect(calls[0].argv).toContain(`--unit=${unit}`);
		expect(calls[1].argv.slice(3)).toEqual([unit]);
		expect(s.getStatus()).toMatchObject({
			phase: "failed",
			error: "Couldn't start the restart: systemd-run didn't finish",
		});
		expect(s.shutdown).not.toHaveBeenCalled();

		// systemd starts the handoff only now.
		let now = 0;
		const run = vi.fn(() => true);
		const late = startHandoff(calls[0].argv.at(-1) ?? "", {
			alive: () => false,
			health: async () => null,
			sleep: async (ms) => {
				now += ms;
			},
			now: () => now,
			launch: () => ({ exited: () => true, kill: () => {} }),
			run,
			task: async () => null,
		}).catch((e: NodeJS.ErrnoException) => e.code);
		expect(await late).toBe("ENOENT");
		expect(run).not.toHaveBeenCalled();
	});

	it("gives the handoff an HTTPS address to check when the workspace serves HTTPS", async () => {
		const { s } = service({});
		s.env.PRISMALENS_PROTOCOL = "https";
		await s.install(NEXT, true);
		await settled(s);
		const cfg = JSON.parse(readFileSync(join(workspace, "state/update/handoff.json"), "utf8"));
		expect(cfg.healthUrl).toBe("https://127.0.0.1:3999/api/instance");
	});

	it("treats a user's own systemd unit as a terminal copy", async () => {
		const { s } = service({});
		s.env.INVOCATION_ID = "abc";
		s.platform = "linux";
		await s.install(NEXT, true);
		await settled(s);
		const cfg = JSON.parse(readFileSync(join(workspace, "state/update/handoff.json"), "utf8"));
		expect(cfg.mode).toBe("terminal");
		expect(restartExitCode()).toBe(0);
	});

	it("reads the installer's bin folder from its receipt", async () => {
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, "receipt"), `version=${CURRENT}\nbin_dir=/home/me/.local/bin\n`);
		const { s } = service({});
		await s.install(NEXT, true);
		await settled(s);
		const cfg = JSON.parse(readFileSync(join(workspace, "state/update/handoff.json"), "utf8"));
		expect(cfg.binDir).toBe("/home/me/.local/bin");
	});
});

describe("UpdateService concurrency", () => {
	it("starts one install when two arrive together", async () => {
		const { s, installer } = service({});
		const results = await Promise.allSettled([s.install(NEXT, true), s.install(NEXT, true)]);
		expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
		expect(refused.reason).toMatchObject({ code: "CONFLICT" });
		await settled(s);
		expect(installer).toHaveBeenCalledOnce();
	});
});

describe("UpdateService overlapping and held installs", () => {
	it("leaves a running install's policy alone when it refuses a second Stop them and install, so a live run still aborts it", async () => {
		let live = 0;
		let counts = 0;
		let reached = () => {};
		let release = (_turns: number) => {};
		const atTurnCount = new Promise<void>((resolve) => { reached = resolve; });
		const held = new Promise<number>((resolve) => { release = resolve; });
		const { s, installer, handoff } = service({
			// The second request's third count is the one it reads its turns from.
			running: () => {
				counts += 1;
				if (counts !== 3) return live;
				reached();
				return held as unknown as number;
			},
			spawn: fakeInstaller(0, () => {
				live = 1;
			}),
		});
		const second = s.install(NEXT, true, "stop");
		const refused = expect(second).rejects.toMatchObject({
			code: "CONFLICT",
			message: "An install is already under way.",
		});
		await atTurnCount;
		expect(await s.install(NEXT, true)).toMatchObject({ phase: "downloading", version: NEXT });
		release(1);
		await refused;
		expect(await settled(s)).toMatchObject({
			phase: "failed",
			error: `A run started during the install, so PrismaLens kept running ${CURRENT}.`,
		});
		expect(installer).toHaveBeenCalledOnce();
		expect(handoff).not.toHaveBeenCalled();
	});

	it("does not start a held install when checks are turned off while the tick is discovering", async () => {
		let running = 1;
		const { s, about, installer } = service({ running: () => running });
		await s.install(NEXT, true, "idle");
		running = 0;
		const discovery = pauseDiscovery(about);
		const attempt = s.autoInstallTick();
		await discovery.checking;
		await s.setPrefs({ checkForUpdates: false }, true);
		discovery.resume();
		expect(await attempt).toBe(false);
		expect(installer).not.toHaveBeenCalled();
		expect(s.getStatus().phase).toBe("idle");
	});

	it("drops the hold when About sees another offer while turns run, and does not revive it when the offer returns", async () => {
		let running = 1;
		const { s, about, installer } = service({ running: () => running });
		let offer = NEXT;
		about.fetchImpl = vi.fn<typeof fetch>(async (url) =>
			String(url).endsWith("/SHA256SUMS")
				? new Response(null, { status: 302 })
				: new Response(null, {
					status: 302,
					headers: { location: `https://github.com/prismalens/prismalens/releases/tag/v${offer}` },
				}),
		);
		s.fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
		await s.install(NEXT, true, "idle");
		offer = "99.1.0";
		const seen = await s.aboutFor(true, true);
		expect(seen.update.latest).toBe("99.1.0");
		expect(seen.update.install).toEqual({ available: true, liveTurns: 1 });
		offer = NEXT;
		expect((await s.aboutFor(true, true)).update.latest).toBe(NEXT);
		running = 0;
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
	});

	const thrownBy = (act: () => unknown): unknown => {
		try {
			act();
		} catch (error) {
			return error;
		}
		return "nothing thrown";
	};

	it("takes back a held install: the status stays idle, About drops idleFor and the tick with no turns running installs nothing", async () => {
		let running = 1;
		const { s, installer } = service({ running: () => running });
		await s.install(NEXT, true, "idle");
		expect(s.cancelHeld(true)).toMatchObject({ phase: "idle", version: CURRENT, draining: false });
		expect((await s.aboutFor(true)).update.install).toStrictEqual({ available: true, liveTurns: 1 });
		running = 0;
		expect(await s.autoInstallTick()).toBe(false);
		expect(installer).not.toHaveBeenCalled();
		expect(s.getStatus().phase).toBe("idle");
		expect((await s.aboutFor(true)).update.install).toStrictEqual({ available: true });
	});

	it("refuses to take back a held install for a paired device with FORBIDDEN and keeps the hold", async () => {
		const { s } = service({ running: () => 1 });
		await s.install(NEXT, true, "idle");
		const refusal = thrownBy(() => s.cancelHeld(false));
		expect(refusal).toBeInstanceOf(UpdateRefused);
		expect(refusal).toMatchObject({ code: "FORBIDDEN", message: "Only the owner can install an update." });
		expect((await s.aboutFor(true)).update.install).toStrictEqual({ available: true, liveTurns: 1, idleFor: NEXT });
	});

	it("refuses with CONFLICT to take back a held install that has begun, and the install carries on", async () => {
		let running = 1;
		const { s, installer, handoff } = service({ running: () => running });
		await s.install(NEXT, true, "idle");
		running = 0;
		expect(await s.autoInstallTick()).toBe(true);
		const refusal = thrownBy(() => s.cancelHeld(true));
		expect(refusal).toBeInstanceOf(UpdateRefused);
		expect(refusal).toMatchObject({
			code: "CONFLICT",
			message: "The turns ended and the install has begun, so it can't be cancelled now.",
		});
		expect(await settled(s)).toMatchObject({ phase: "restarting", version: NEXT });
		expect(installer).toHaveBeenCalledOnce();
		expect(handoff).toHaveBeenCalledOnce();
	});
});

describe("UpdateService races at the last turn count", () => {
	// Pauses the next count of running turns until release() answers it.
	const gate = () => {
		let armed = false;
		let reached = () => {};
		let release = (_turns: number) => {};
		const at = new Promise<void>((resolve) => { reached = resolve; });
		const answer = new Promise<number>((resolve) => { release = resolve; });
		return {
			arm: () => { armed = true; },
			at,
			release: (turns: number) => release(turns),
			count: (otherwise: number) => {
				if (!armed) return otherwise;
				armed = false;
				reached();
				return answer as unknown as number;
			},
		};
	};

	it("refuses Install when idle with CONFLICT when an install starts during its last turn count, and keeps no hold", async () => {
		const g = gate();
		let counts = 0;
		let live = 0;
		const { s, installer } = service({
			running: () => {
				counts += 1;
				if (counts === 3) g.arm();
				return g.count(live);
			},
			spawn: fakeInstaller(1),
		});
		const held = s.install(NEXT, true, "idle");
		await g.at;
		expect(await s.install(NEXT, true)).toMatchObject({ phase: "downloading", version: NEXT });
		live = 1;
		g.release(1);
		await expect(held).rejects.toMatchObject({
			code: "CONFLICT",
			message: "An install is already under way.",
		});
		expect(installer).toHaveBeenCalledOnce();
		// About hides a hold while an install runs, so look once the failed one has ended.
		expect(await settled(s)).toMatchObject({ phase: "failed" });
		expect((await s.aboutFor(true)).update.install).toStrictEqual({ available: true, liveTurns: 1 });
	});

	it("refuses an install when the channel changes during its last turn count", async () => {
		const g = gate();
		let counts = 0;
		const { s, installer } = service({
			running: () => {
				counts += 1;
				if (counts === 3) g.arm();
				return g.count(0);
			},
		});
		const attempt = s.install(NEXT, true);
		await g.at;
		writeFileSync(join(workspace, "config/channel.json"), '{"channel":"nightly"}\n');
		g.release(0);
		await expect(attempt).rejects.toMatchObject({
			code: "CONFLICT",
			message: "The update channel changed during the check. Check again before installing.",
		});
		expect(installer).not.toHaveBeenCalled();
	});

	it("does not start a held install that was taken back during the tick's last turn count", async () => {
		const g = gate();
		let running = 1;
		let ticking = false;
		let counts = 0;
		const { s, installer } = service({
			running: () => {
				if (ticking && ++counts === 2) g.arm();
				return g.count(running);
			},
		});
		await s.install(NEXT, true, "idle");
		running = 0;
		ticking = true;
		const attempt = s.autoInstallTick();
		await g.at;
		s.cancelHeld(true);
		g.release(0);
		expect(await attempt).toBe(false);
		expect(installer).not.toHaveBeenCalled();
		expect(s.getStatus().phase).toBe("idle");
	});
});

describe("UpdateService keeps the running runtime", () => {
	it("refuses when the installer's receipt is ahead of the running copy", async () => {
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, "receipt"), "version=98.9.9\nbin_dir=/x\n");
		const { s, installer } = service({});
		await expect(s.install(NEXT, true)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(installer).not.toHaveBeenCalled();
		await s.setPrefs({ autoInstall: "idle" }, true);
		s.now = () => Date.now() + 60 * 60_000;
		expect(await s.autoInstallTick()).toBe(false);
	});

	it("puts the pl wrappers back on the running version when an install fails after unpacking", async () => {
		const runtimeRoot = join(dataDir, "runtime");
		const bin = join(workspace, "bin");
		mkdirSync(join(runtimeRoot, CURRENT, "bin"), { recursive: true });
		mkdirSync(bin, { recursive: true });
		writeFileSync(join(dataDir, "receipt"), `version=${CURRENT}\nbin_dir=${bin}\n`);
		const unpackedNoPl = vi.fn(() => {
			const child = new EventEmitter() as EventEmitter & {
				stdout: PassThrough;
				stderr: PassThrough;
				kill: () => void;
			};
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.kill = () => {};
			setImmediate(() => {
				// The installer unpacked NEXT and switched the wrappers, but its pl is missing.
				mkdirSync(join(runtimeRoot, NEXT), { recursive: true });
				writeFileSync(join(bin, "pl"), `#!/bin/sh\nexec "${join(runtimeRoot, NEXT, "bin", "pl")}" "$@"\n`);
				child.emit("exit", 0);
			});
			return child;
		});
		const { s } = service({ spawn: unpackedNoPl as never });
		await s.install(NEXT, true);
		expect((await settled(s)).phase).toBe("failed");
		expect(readFileSync(join(bin, "pl"), "utf8")).toContain(join(runtimeRoot, CURRENT, "bin"));
	});
});


it("drains admission and reports a live admitted run as busy", async () => {
 const { s, admission } = service({});
 vi.spyOn(admission, "running").mockReturnValue(1);
 expect(await s.quitCheck()).toEqual({ decision: "busy" });
 expect(s.getStatus().draining).toBe(true);
});
