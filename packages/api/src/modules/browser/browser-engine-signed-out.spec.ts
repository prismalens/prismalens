// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchEngine } from "./browser-engine.js";

interface LaunchOptions {
	args?: string[];
	channel?: string;
	executablePath?: string;
}
const browser = vi.hoisted(() => ({
	launch: (_dir: string, _options: LaunchOptions): void => {},
}));
vi.mock("playwright-core", () => ({
	chromium: {
		// Any file that exists makes the engine try its own Chromium first.
		executablePath: () => process.execPath,
		launchPersistentContext: async (dir: string, options: LaunchOptions) => {
			browser.launch(dir, options);
			return {};
		},
	},
}));

const MARKER = ".starts-signed-out";
const PREFERENCES = "Default/Preferences";
const LOCAL_STATE = "Local State";
const SITE_DATA = "Default/Cookies";

let profile = "";
beforeEach(() => {
	profile = mkdtempSync(join(tmpdir(), "pl-signed-out-"));
});
afterEach(() => {
	browser.launch = () => {};
	rmSync(profile, { recursive: true, force: true });
});

function seed(files: Record<string, string>): void {
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(profile, name)), { recursive: true });
		writeFileSync(join(profile, name), content);
	}
}

/** The profile's files and their text, without the marker. */
function contents(): Record<string, string> {
	const names = readdirSync(profile, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && e.name !== MARKER)
		.map((e) => join(e.parentPath, e.name).slice(profile.length + 1).replaceAll("\\", "/"))
		.sort();
	return Object.fromEntries(names.map((n) => [n, readFileSync(join(profile, n), "utf8")]));
}

/** Starts the engine and returns what the profile held when the browser was started. */
async function atLaunch(platform: NodeJS.Platform): Promise<Record<string, string> | null> {
	let held: Record<string, string> | null = null;
	browser.launch = () => {
		held = contents();
	};
	await launchEngine(profile, [], undefined, platform);
	return held;
}

const preferences = (accounts: unknown[]) => JSON.stringify({ account_info: accounts });
const localState = (...names: string[]) =>
	JSON.stringify({
		profile: { info_cache: Object.fromEntries(names.map((n, i) => [`Profile ${i}`, { user_name: n }])) },
	});

describe("launch switches", () => {
	it.each(["win32", "darwin", "linux"] as const)("Given Chromium, Chrome and Edge all fail on %s, When each is tried, Then each gets one disable-features switch naming the sign-in features", async (platform) => {
		const tried: LaunchOptions[] = [];
		browser.launch = (_dir, options) => {
			tried.push(options);
			throw new Error("not started");
		};
		await launchEngine(profile, [], undefined, platform);
		const wanted = [
			"msImplicitSignin",
			"msForceBrowserSignIn",
			"PasswordManagerOnboarding",
			"AutofillServerCommunication",
		];
		const seen = tried.map(({ args = [], channel, executablePath }) => {
			const switches = args.filter((a) => a.startsWith("--disable-features="));
			const listed = switches.at(-1)?.split("=")[1]?.split(",") ?? [];
			return {
				browser: channel ?? executablePath,
				switches: switches.length,
				missing: wanted.filter((f) => !listed.includes(f)),
			};
		});
		expect(seen).toStrictEqual([
			{ browser: process.execPath, switches: 1, missing: [] },
			{ browser: "chrome", switches: 1, missing: [] },
			{ browser: "msedge", switches: 1, missing: [] },
		]);
	});
});

const ACCOUNTS = [
	["account_info in Preferences", { [PREFERENCES]: preferences([{ email: "someone@example.invalid" }]) }],
	["a user_name in Local State", { [LOCAL_STATE]: localState("", "someone@example.invalid") }],
] as const;

describe("a profile without the signed-out marker that holds a browser account", () => {
	it.each(ACCOUNTS)("Given %s, When the engine starts on win32, Then the profile is removed before the browser starts and marked", async (_where, account) => {
		seed({ ...account, [SITE_DATA]: "fixture site data" });
		expect(await atLaunch("win32")).toStrictEqual({});
		expect(existsSync(join(profile, MARKER))).toBe(true);
	});

	describe.each(["darwin", "linux"] as const)("on %s", (platform) => {
		it.each(ACCOUNTS)("Given %s, When the engine starts, Then the profile is kept whole and marked", async (_where, account) => {
			const files = { ...account, [SITE_DATA]: "fixture site data" };
			seed(files);
			expect(await atLaunch(platform)).toStrictEqual(files);
			expect(existsSync(join(profile, MARKER))).toBe(true);
		});
	});
});

describe("a profile that is kept", () => {
	it("Given the signed-out marker and an account, When the engine starts, Then the profile is kept whole", async () => {
		const files = {
			[PREFERENCES]: preferences([{ email: "someone@example.invalid" }]),
			[LOCAL_STATE]: localState("someone@example.invalid"),
			[SITE_DATA]: "fixture site data",
		};
		seed({ ...files, [MARKER]: "" });
		expect(await atLaunch("win32")).toStrictEqual(files);
		expect(existsSync(join(profile, MARKER))).toBe(true);
	});

	it.each([
		["no account", { [PREFERENCES]: preferences([]), [LOCAL_STATE]: localState(""), [SITE_DATA]: "fixture site data" }],
		["no Preferences or Local State", { [SITE_DATA]: "fixture site data" }],
		["unparsable JSON", { [PREFERENCES]: "not json{", [LOCAL_STATE]: "not json{", [SITE_DATA]: "fixture site data" }],
	])("Given no marker and %s, When the engine starts, Then the profile is kept whole and marked", async (_what, files) => {
		seed(files);
		expect(await atLaunch("win32")).toStrictEqual(files);
		expect(existsSync(join(profile, MARKER))).toBe(true);
	});
});
