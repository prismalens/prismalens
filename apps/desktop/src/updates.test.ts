// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createUpdateManifestSignatures,
	generateUpdateSigningKeypair,
} from "builder-util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneInstalledUpdate } from "./pending-update.js";
import { checkUpdate } from "./updates.js";

const release = vi.hoisted(() => ({
	nightly: "1.1.0-nightly.20261207.1",
	stable: "1.0.1",
	active: undefined as Promise<string[]> | undefined,
	resources: "",
	manifest: (version: string, _channel: string): object => ({ version }),
	downloads: [] as string[],
	installArgs: [] as unknown[][],
	quit: () => {},
	cacheDir: undefined as string | undefined,
	finishDownload: Promise.resolve(),
	ready: "",
	installed: [] as string[],
	nightlyStarted: () => {},
	finishNightly: Promise.resolve(),
	checks: [] as string[],
	feedCalls: [] as unknown[],
	stableFails: false,
	available: true,
	waitForCheck: Promise.resolve(),
	installError: undefined as Error | undefined,
}));

const installer = (version: string) => Buffer.from(`PrismaLens installer ${version}`);
const digest = (version: string) =>
	createHash("sha512").update(installer(version)).digest("base64");

/** The metadata electron-builder publishes in latest*.yml, before signing. */
function unsigned(version: string) {
	const url = `PrismaLens-${version}.exe`;
	const sha512 = digest(version);
	return {
		version,
		files: [{ url, sha512, size: installer(version).length }],
		path: url,
		sha512,
		releaseDate: "2026-12-14T00:00:00.000Z",
	};
}

/** Real EBUM1 signatures, shaped as electron-builder writes them. */
function signed(version: string, keys: string[]) {
	const info = unsigned(version);
	const signatures = createUpdateManifestSignatures(info, keys);
	return { ...info, signature: signatures[0].signature, signatures };
}

const oldKey = generateUpdateSigningKeypair();
const newKey = generateUpdateSigningKeypair();
const unknownKey = generateUpdateSigningKeypair();

/** Writes the trust list into the installed app's app-update.yml. */
function trust(...keys: { publicKeyPem: string }[]) {
	const pems = keys
		.map((key) => `  - |-\n${key.publicKeyPem.replace(/^/gm, "    ")}\n`)
		.join("");
	writeFileSync(
		join(release.resources, "app-update.yml"),
		`provider: github\nowner: prismalens\nrepo: prismalens\nupdateManifestPublicKeys:\n${pems}`,
	);
}

beforeAll(() => {
	release.resources = mkdtempSync(join(tmpdir(), "pl-resources-"));
});

beforeEach(() => {
	trust(oldKey);
	release.manifest = (version) => signed(version, [oldKey.privateKeyPem]);
});

afterAll(() => {
	rmSync(release.resources, { recursive: true, force: true });
});

vi.mock("electron-updater", async () => {
	const { createHash } = await import("node:crypto");
	const { EventEmitter } = await import("node:events");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	class Updater extends EventEmitter {
		channel = "latest";
		version = "";
		autoDownload = true;
		autoInstallOnAppQuit = true;
		feed: unknown;

		setFeedURL(value: unknown) {
			if ((value as { url?: string }).url === "not a URL") throw new Error("invalid URL");
			this.feed = value;
			release.feedCalls.push(value);
		}

		async checkForUpdates() {
			const channel = this.channel;
			release.checks.push(channel);
			await release.waitForCheck;
			if (channel === "latest" && release.stableFails)
				throw new Error("stable lookup unavailable");
			this.version = (this.feed as { url?: string } | undefined)?.url === "https://example.test/feed" ? "9.8.7" : channel === "nightly" ? release.nightly : release.stable;
			return {
				isUpdateAvailable: release.available,
				updateInfo: release.manifest(this.version, channel),
				downloadPromise: this.autoDownload ? this.downloadUpdate() : null,
			};
		}

		downloadUpdate() {
			if (release.active) return release.active;
			const version = this.version;
			release.downloads.push(version);
			release.quit = () => {};
			const wait = version === release.nightly ? release.finishNightly : release.finishDownload;
			const fileName = `PrismaLens-${version}.exe`;
			const pending = join(release.cacheDir ?? "/fixture", "pending");
			// The cache holds its metadata before the download settles.
			if (release.cacheDir) {
				mkdirSync(pending, { recursive: true });
				const bytes = `PrismaLens installer ${version}`;
				const sha512 = createHash("sha512").update(bytes).digest("base64");
				writeFileSync(join(pending, fileName), bytes);
				writeFileSync(join(pending, "update-info.json"), JSON.stringify({ fileName, sha512 }));
			}
			// electron-updater 6.8 resolves with the downloaded paths.
			release.active = wait.then(() => {
				release.ready = version;
				release.active = undefined;
				this.emit("update-downloaded", { version });
				// BaseUpdater 6.8 checks the flag both at registration and at quit.
				if (this.autoInstallOnAppQuit) {
					release.quit = () => {
						if (this.autoInstallOnAppQuit) release.installed.push(version);
					};
				}
				return [join(pending, fileName)];
			});
			if (version === release.nightly) release.nightlyStarted();
			return release.active;
		}

		quitAndInstall(...args: unknown[]) {
			release.installArgs.push(args);
			if (release.installError) {
				this.emit("error", release.installError);
				return;
			}
			release.installed.push(release.ready);
		}
	}
	// The real CommonJS module names no `autoUpdater` export under ESM, so only the default is offered.
	return { default: { AppImageUpdater: Updater, NsisUpdater: Updater, DebUpdater: Updater, autoUpdater: new Updater() } };
});

it.skipIf(process.platform === "darwin")("reports an install error after the user restarts a downloaded update", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	const error = new Error("permission denied");
	release.installError = error;
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const offer = await checkUpdate(owner, "stable", true);
		if (offer.kind !== "found") throw new Error("Expected update offer");
		const download = await offer.update.download;
		if (!download) throw new Error("Expected downloaded update");
		const failed = vi.fn();
		download.restart(failed);
		expect(failed.mock.calls).toEqual([[error]]);
	} finally {
		release.installError = undefined;
		vi.unstubAllEnvs();
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("looks up only the selected nightly feed for a Scoop desktop install", async () => {
	release.checks = [];
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	try {
		expect(await checkUpdate("scoop", "nightly")).toMatchObject({
			kind: "found",
			update: { version: release.nightly },
		});
		expect(release.checks).toEqual(["nightly"]);
	} finally {
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("reports a failed stable lookup when nightly has no available update", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	release.stableFails = true;
	release.available = false;
	try {
		expect(await checkUpdate("native-dmg", "nightly")).toEqual({ kind: "failed" });
	} finally {
		release.stableFails = false;
		release.available = true;
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("queues interactive and read-only macOS checks on the shared updater", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	release.checks = [];
	let finish = () => {};
	release.waitForCheck = new Promise<void>((resolve) => { finish = resolve; });
	const first = checkUpdate("native-dmg", "nightly", true);
	const second = checkUpdate("native-dmg", "stable");
	try {
		await Promise.resolve();
		expect(release.checks).toEqual(["latest"]);
	} finally {
		finish();
		await Promise.all([first, second]);
		release.waitForCheck = Promise.resolve();
		if (platform) Object.defineProperty(process, "platform", platform);
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it.skipIf(process.platform === "darwin")("installs the stable artifact when Stable is requested during a nightly download", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	let finish = () => {};
	release.finishNightly = new Promise<void>((resolve) => { finish = resolve; });
	const started = new Promise<void>((resolve) => { release.nightlyStarted = resolve; });
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const nightly = checkUpdate(owner, "nightly", true);
		await started;
		const stable = checkUpdate(owner, "stable", true);
		// Read-only discovery is independent of the in-flight native download.
		expect(await checkUpdate(owner, "stable")).toMatchObject({
			kind: "found",
			update: { version: release.stable },
		});
		finish();
		const [first, next] = await Promise.all([nightly, stable]);
		if (first.kind !== "found" || next.kind !== "found")
			throw new Error("Expected offers for both channels");
		expect(first.update.version).toBe(release.nightly);
		expect(next.update.version).toBe(release.stable);
		const stale = await first.update.download;
		const current = await next.update.download;
		if (!stale || !current) throw new Error("Expected downloads for both channels");
		release.installArgs = [];
		stale.restart();
		current.restart();
		expect(release.installed).toEqual([release.stable]);
		// electron-updater 6.8 takes (isSilent, isForceRunAfter) positionally.
		expect(release.installArgs).toEqual([[true, true]]);
	} finally {
		finish();
		vi.unstubAllEnvs();
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});


it("uses the trimmed generic feed override for update checks", async () => {
 const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
 Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
 vi.stubEnv("PRISMALENS_UPDATE_FEED", "  https://example.test/feed  ");
 vi.resetModules();
 release.feedCalls = [];
 try {
  const updates = await import("./updates.js");
  expect(updates.UPDATE_FEED).toBe("https://example.test/feed");
  expect(await updates.checkUpdate("scoop", "stable")).toMatchObject({ kind: "found", update: { version: "9.8.7" } });
  expect(release.feedCalls).toEqual([{ provider: "generic", url: "https://example.test/feed" }]);
 } finally {
  vi.unstubAllEnvs();
  vi.resetModules();
  if (resources) Object.defineProperty(process, "resourcesPath", resources);
  else Reflect.deleteProperty(process, "resourcesPath");
 }
});


it.skipIf(process.platform === "darwin")("records the pending version once a download succeeds, so launching that version prunes it", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	const root = mkdtempSync(join(tmpdir(), "pl-updates-"));
	const cacheDir = join(root, "@prismalensdesktop-updater");
	const pending = join(cacheDir, "pending");
	const receipt = join(pending, "prismalens-download.json");
	vi.stubEnv("LOCALAPPDATA", root);
	vi.stubEnv("XDG_CACHE_HOME", root);
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	let finish = () => {};
	release.cacheDir = cacheDir;
	release.finishDownload = new Promise<void>((resolve) => { finish = resolve; });
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const offer = await checkUpdate(owner, "stable", true);
		if (offer.kind !== "found") throw new Error("Expected update offer");
		pruneInstalledUpdate(cacheDir, release.stable);
		expect(statSync(pending).isDirectory()).toBe(true);
		expect(existsSync(receipt)).toBe(false);
		finish();
		if (!(await offer.update.download)) throw new Error("Expected downloaded update");
		expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({
			fileName: `PrismaLens-${release.stable}.exe`,
			sha512: digest(release.stable),
			version: release.stable,
		});
		pruneInstalledUpdate(cacheDir, "1.0.0");
		expect(statSync(pending).isDirectory()).toBe(true);
		pruneInstalledUpdate(cacheDir, release.stable);
		expect(existsSync(pending)).toBe(false);
	} finally {
		finish();
		release.cacheDir = undefined;
		release.finishDownload = Promise.resolve();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("returns failed when the feed override is invalid", async () => {
 const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
 Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
 vi.stubEnv("PRISMALENS_UPDATE_FEED", "not a URL");
 vi.resetModules();
 const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
 try {
  const updates = await import("./updates.js");
  expect(await updates.checkUpdate("scoop", "stable")).toEqual({ kind: "failed" });
  expect(warn).toHaveBeenCalledExactlyOnceWith("Desktop update check failed", new Error("invalid URL"));
 } finally {
  warn.mockRestore();
  vi.unstubAllEnvs();
  vi.resetModules();
  if (resources) Object.defineProperty(process, "resourcesPath", resources);
  else Reflect.deleteProperty(process, "resourcesPath");
 }
});

/** Calls the public seam on a fresh module, as a packaged native install, and waits for any download. */
async function install(channel: "stable" | "nightly") {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	vi.resetModules();
	release.downloads = [];
	release.checks = [];
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const updates = await import("./updates.js");
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const result = await updates.checkUpdate(owner, channel, true);
		const download = result.kind === "found" ? await result.update.download : undefined;
		return { result, download };
	} finally {
		warn.mockRestore();
		vi.unstubAllEnvs();
		vi.resetModules();
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
}

const missing = { kind: "failed", reason: "Missing update signature." };
const invalid = { kind: "failed", reason: "Invalid update signature." };

async function expectRefused(channel: "stable" | "nightly", refusal: object) {
	const { result } = await install(channel);
	expect(result).toEqual(refusal);
	expect(release.downloads).toEqual([]);
}

async function expectDownloaded(channel: "stable" | "nightly", version: string) {
	const { result, download } = await install(channel);
	expect(result).toMatchObject({ kind: "found", update: { version, channel } });
	expect(release.downloads).toEqual([version]);
	expect(download).toEqual({
		restart: expect.any(Function),
		setInstallOnQuit: expect.any(Function),
	});
}

describe.skipIf(process.platform === "darwin")("signed update metadata", () => {
	const good = () => signed(release.stable, [oldKey.privateKeyPem]);
	const otherFile = { url: "Other.exe", sha512: digest("other"), size: 1 };

	it.each([
		["carries no signature", () => unsigned(release.stable), missing],
		["is signed by an untrusted key", () => signed(release.stable, [unknownKey.privateKeyPem]), invalid],
		["has a garbage signature", () => ({ ...unsigned(release.stable), signature: "bm90IGEgc2lnbmF0dXJl" }), invalid],
		["had its sha512 changed after signing", () => {
			const info = good();
			return { ...info, files: [{ ...info.files[0], sha512: digest("other") }] };
		}, invalid],
		["had its size changed after signing", () => {
			const info = good();
			return { ...info, files: [{ ...info.files[0], size: info.files[0].size + 1 }] };
		}, invalid],
		["had its file URL changed after signing", () => {
			const info = good();
			return { ...info, files: [{ ...info.files[0], url: otherFile.url }] };
		}, invalid],
		["had a file added after signing", () => {
			const info = good();
			return { ...info, files: [...info.files, otherFile] };
		}, invalid],
		["reuses the signature of another version", () => {
			const other = signed("1.0.0", [oldKey.privateKeyPem]);
			return { ...good(), signature: other.signature, signatures: other.signatures };
		}, invalid],
	])("refuses before download when the selected metadata %s", async (_name, manifest, refusal) => {
		release.manifest = manifest;
		await expectRefused("stable", refusal);
	});

	it.each([
		["only the legacy signature field", () => {
			const { signatures: _, ...info } = good();
			return info;
		}],
		["only the signatures list", () => {
			const { signature: _, ...info } = good();
			return info;
		}],
	])("downloads metadata with %s", async (_name, manifest) => {
		release.manifest = manifest;
		await expectDownloaded("stable", release.stable);
	});

	it("accepts a new-key signature when the client trusts the old and new keys", async () => {
		trust(oldKey, newKey);
		release.manifest = (version) => signed(version, [newKey.privateKeyPem]);
		await expectDownloaded("stable", release.stable);
	});

	it("accepts a dual-signed release when the client trusts only the old key", async () => {
		release.manifest = (version) => signed(version, [newKey.privateKeyPem, oldKey.privateKeyPem]);
		await expectDownloaded("stable", release.stable);
	});

	it("refuses a new-key signature when the client trusts only an unknown key", async () => {
		trust(unknownKey);
		release.manifest = (version) => signed(version, [newKey.privateKeyPem]);
		await expectRefused("stable", invalid);
	});

	describe("when nightly selects between two feeds", () => {
		const newerStable = "2.0.0";
		const original = release.stable;
		beforeAll(() => {
			release.stable = newerStable;
		});
		afterAll(() => {
			release.stable = original;
		});

		it("refuses an unsigned newer stable even though nightly is signed", async () => {
			release.manifest = (version, channel) =>
				channel === "latest" ? unsigned(version) : signed(version, [oldKey.privateKeyPem]);
			await expectRefused("nightly", missing);
		});

		it("downloads a signed newer stable even though nightly is unsigned", async () => {
			release.manifest = (version, channel) =>
				channel === "latest" ? signed(version, [oldKey.privateKeyPem]) : unsigned(version);
			await expectDownloaded("nightly", newerStable);
		});

		it("verifies the stable metadata fetched again for the download, not the first answer", async () => {
			let stableAnswers = 0;
			release.manifest = (version, channel) => {
				if (channel === "latest" && ++stableAnswers === 2)
					return signed(version, [unknownKey.privateKeyPem]);
				return signed(version, [oldKey.privateKeyPem]);
			};
			await expectRefused("nightly", invalid);
			expect(release.checks).toEqual(["latest", "nightly", "latest"]);
		});
	});

	describe("when the nightly lookup fails and stable is selected", () => {
		const failNightly = (stable: (version: string) => object) => (version: string, channel: string) => {
			if (channel === "nightly") throw new Error("nightly lookup unavailable");
			return stable(version);
		};

		it("refuses an unsigned stable fallback", async () => {
			release.manifest = failNightly(unsigned);
			await expectRefused("nightly", missing);
		});

		it("downloads a signed stable fallback", async () => {
			release.manifest = failNightly((version) => signed(version, [oldKey.privateKeyPem]));
			await expectDownloaded("nightly", release.stable);
		});
	});

	it.each([
		{ state: "default", toggles: [], expected: [] },
		{ state: "enabled", toggles: [true], expected: [release.stable] },
		{ state: "disabled again", toggles: [true, false], expected: [] },
	])("installs on quit only while enabled: $state", async ({ toggles, expected }) => {
		release.installed = [];
		const { download } = await install("stable");
		if (!download) throw new Error("Expected downloaded update");
		for (const enabled of toggles) download.setInstallOnQuit(enabled);
		expect(release.installed).toEqual([]);
		release.quit();
		expect(release.installed).toEqual(expected);
	});
});

describe("macOS disk image offer", () => {
	const name = `PrismaLens-${release.stable}-mac-arm64-unsigned.dmg`;
	const file = { url: name, sha512: digest(release.stable), size: installer(release.stable).length };

	/** Signed the way the release feed is, over whatever file the metadata lists. */
	function feed(listed: typeof file, keys = [oldKey.privateKeyPem]) {
		const info = {
			version: release.stable,
			files: [listed],
			path: listed.url,
			sha512: listed.sha512,
			releaseDate: "2026-12-14T00:00:00.000Z",
		};
		if (!keys.length) return info;
		const signatures = createUpdateManifestSignatures(info, keys);
		return { ...info, signature: signatures[0].signature, signatures };
	}

	/** An interactive check from a packaged macOS app. */
	async function checkMac() {
		const platform = Object.getOwnPropertyDescriptor(process, "platform");
		const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
		Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
		Object.defineProperty(process, "resourcesPath", { configurable: true, value: release.resources });
		vi.resetModules();
		release.downloads = [];
		release.installArgs = [];
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const updates = await import("./updates.js");
			const result = await updates.checkUpdate("native-dmg", "stable", true);
			if (result.kind === "found") await result.update.download;
			return result;
		} finally {
			warn.mockRestore();
			vi.resetModules();
			if (platform) Object.defineProperty(process, "platform", platform);
			if (resources) Object.defineProperty(process, "resourcesPath", resources);
			else Reflect.deleteProperty(process, "resourcesPath");
		}
	}

	const expectNoSquirrel = () => {
		expect(release.downloads).toEqual([]);
		expect(release.installArgs).toEqual([]);
	};

	it("offers the signed DMG by its release URL, checksum, size and name, with no native download", async () => {
		release.manifest = () => feed(file);
		expect(await checkMac()).toEqual({
			kind: "found",
			update: {
				version: release.stable,
				channel: "stable",
				url: `https://github.com/prismalens/prismalens/releases/tag/v${release.stable}`,
				dmg: {
					url: `https://github.com/prismalens/prismalens/releases/download/v${release.stable}/${name}`,
					sha512: file.sha512,
					size: file.size,
					name,
				},
			},
		});
		expectNoSquirrel();
	});

	it.each([
		["carries no signature", () => feed(file, []), missing],
		["is signed by an untrusted key", () => feed(file, [unknownKey.privateKeyPem]), invalid],
		["had its sha512 changed after signing", () => ({ ...feed(file), files: [{ ...file, sha512: digest("other") }] }), invalid],
	])("refuses a DMG offer when the metadata %s, without calling Squirrel", async (_case, manifest, refusal) => {
		release.manifest = manifest;
		expect(await checkMac()).toEqual(refusal);
		expectNoSquirrel();
	});

	it("refuses signed metadata that lists a zip and no DMG, without calling Squirrel", async () => {
		release.manifest = () => feed({ ...file, url: name.replace(/\.dmg$/, ".zip") });
		expect((await checkMac()).kind).toBe("failed");
		expectNoSquirrel();
	});
});
