// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	devHome,
	HomeRefusedError,
	inspectHome,
	sourceCheckout,
} from "@prismalens/config";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDesktopHome, resolveDesktopHome } from "./home.js";

// These cases inspect `~/.prismalens`; they run against an empty temporary home, never the real one.
const fakeHome = await vi.hoisted(async () => {
	const { mkdtempSync, realpathSync } = await import("node:fs");
	const { tmpdir: temp } = await import("node:os");
	const { join: joined } = await import("node:path");
	const dir = realpathSync(mkdtempSync(joined(temp(), "pl-desktop-home-")));
	process.env.HOME = dir;
	process.env.USERPROFILE = dir;
	return dir;
});
afterAll(() => rmSync(fakeHome, { recursive: true, force: true }));

const set = join(homedir(), "pl-elsewhere");

describe("resolveDesktopHome", () => {
	it("a packed app keeps Electron's own userData and uses ~/.prismalens", () => {
		expect(resolveDesktopHome({}, process.platform, true)).toEqual({
			home: join(homedir(), ".prismalens"),
			profile: null,
		});
	});

	it("with PRISMALENS_HOME set, the profile moves into it as H/desktop", () => {
		expect(
			resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true),
		).toEqual({ home: set, profile: join(set, "desktop") });
	});

	it("leaves the equals-form profile switch to Electron and preserves PRISMALENS_HOME", () => {
		expect(
			resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
				join(homedir(), "app"),
				`--user-data-dir=${join(homedir(), "chosen")}`,
			]),
		).toEqual({ home: set, profile: null });
	});

	it("uses the PRISMALENS_HOME profile when the equals-form profile switch is empty", () => {
		expect(
			resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
				"--user-data-dir=",
			]),
		).toEqual({ home: set, profile: join(set, "desktop") });
	});

	it("resolves the two-argument profile path and preserves PRISMALENS_HOME", () => {
		expect(
			resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
				join(homedir(), "app"),
				"--user-data-dir",
				"chosen profile",
			]),
		).toEqual({ home: set, profile: resolve("chosen profile") });
	});

	it.each([
		{ form: "at the end of argv", args: ["--user-data-dir"] },
		{ form: "before another flag", args: ["--user-data-dir", "--no-sandbox"] },
	])("uses the default home profile with a bare switch $form", ({ args }) => {
		expect(
			resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
				join(homedir(), "app"),
				...args,
			]),
		).toEqual({ home: set, profile: join(set, "desktop") });
	});

	it.each(["--no-sandbox", "--user-data-directory=x"])(
		"derives the profile from PRISMALENS_HOME when argv contains %s",
		(arg) => {
			expect(
				resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
					join(homedir(), "app"),
					arg,
				]),
			).toEqual({ home: set, profile: join(set, "desktop") });
		},
	);

	it("an app run from source gets the checkout's dev home and a profile inside it", () => {
		const home = devHome(homedir(), sourceCheckout() as string);
		expect(resolveDesktopHome({}, process.platform, false)).toEqual({
			home,
			profile: join(home, "desktop"),
		});
	});
});

describe("openDesktopHome", () => {
	it("returns a refused home unchanged without opening it", () => {
		const input = { refused: "refused", legacy: null };
		const open = vi.fn();
		expect(openDesktopHome(input, open)).toBe(input);
		expect(open).not.toHaveBeenCalled();
	});

	it("opens a resolved home and returns the input", () => {
		const input = { home: set, profile: join(set, "desktop") };
		const open = vi.fn();
		expect(openDesktopHome(input, open)).toBe(input);
		expect(open).toHaveBeenCalledExactlyOnceWith(set);
	});

	it.each([
		{
			error: new HomeRefusedError("legacy", set, "legacy home"),
			refused: "legacy home",
			legacy: set,
		},
		{
			error: new HomeRefusedError("foreign", set, "foreign home"),
			refused: "foreign home",
			legacy: null,
		},
		{ error: new Error("write failed"), refused: "write failed", legacy: null },
		{ error: "unexpected", refused: "unexpected", legacy: null },
	])(
		"reports $refused with legacy path $legacy",
		({ error, refused, legacy }) => {
			const input = { home: set, profile: null };
			const open = vi.fn(() => {
				throw error;
			});
			expect(openDesktopHome(input, open)).toEqual({ refused, legacy });
			expect(open).toHaveBeenCalledExactlyOnceWith(set);
		},
	);

	it("writes a format 1 marker before the desktop profile is created", () => {
		const root = mkdtempSync(join(tmpdir(), "desktop-home-"));
		try {
			const home = join(root, "home");
			const input = { home, profile: join(home, "desktop") };
			expect(openDesktopHome(input)).toBe(input);
			expect(
				JSON.parse(readFileSync(join(home, "home.json"), "utf8")).format,
			).toBe(1);
			mkdirSync(input.profile);
			expect(inspectHome(home).kind).toBe("open");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("refuses an unmarked home containing only a desktop profile as foreign", () => {
		const root = mkdtempSync(join(tmpdir(), "desktop-home-"));
		try {
			const home = join(root, "home");
			mkdirSync(join(home, "desktop"), { recursive: true });
			expect(inspectHome(home)).toEqual({
				kind: "refused",
				error: new HomeRefusedError(
					"foreign",
					home,
					`${home} isn't empty and isn't a PrismaLens home; choose a new or empty folder. Nothing was changed.`,
				),
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
