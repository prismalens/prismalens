// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LauncherEnv, planLauncher } from "./launcher.js";
import { readOwnHome } from "./own-home.js";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pl-own-home-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const write = (text: string) => writeFileSync(join(dir, "own-home.json"), text);

describe("readOwnHome", () => {
	it("is null for a build that carries no file", () => {
		expect(readOwnHome(dir)).toBeNull();
	});

	it("reads the home, name and app id the install script wrote", () => {
		const own = { home: join(dir, "home"), name: "PrismaLens combined", appUserModelId: "io.prismalens.combined" };
		write(JSON.stringify(own));
		expect(readOwnHome(dir)).toEqual(own);
	});

	it.each([
		["cut short", '{"home":'],
		["without a home", '{"name":"x","appUserModelId":"y"}'],
		["with a relative home", '{"home":"home","name":"x","appUserModelId":"y"}'],
	])("throws for a file %s, so the default home is never opened instead", (_what, text) => {
		write(text);
		expect(() => readOwnHome(dir)).toThrow();
	});
});

describe("planLauncher for a build with its own home", () => {
	it("writes a Start menu entry of its own name and leaves PrismaLens.lnk alone", () => {
		const exe = "C:\\own\\app\\PrismaLens.exe";
		const env: LauncherEnv = {
			platform: "win32",
			execPath: exe,
			resourcesPath: "C:\\own\\app\\resources",
			home: "C:\\Users\\u",
			appData: "C:\\Users\\u\\AppData\\Roaming",
			exists: () => false,
			readText: () => null,
			isLink: () => false,
			stamp: "zip",
			own: { home: "C:\\own\\home", name: "PrismaLens combined", appUserModelId: "io.prismalens.combined" },
		};
		expect(planLauncher(env, () => null)).toEqual({
			kind: "shortcut",
			path: "C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\PrismaLens combined.lnk",
			operation: "create",
			options: {
				target: exe,
				icon: exe,
				iconIndex: 0,
				appUserModelId: "io.prismalens.combined",
				description: "PrismaLens combined desktop app",
			},
		});
	});
});
