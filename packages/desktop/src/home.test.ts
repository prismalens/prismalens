// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { homedir } from "node:os";
import { join } from "node:path";
import { devHome, sourceCheckout } from "@prismalens/config";
import { describe, expect, it } from "vitest";
import { resolveDesktopHome } from "./home.js";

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

	it.each([
		{ form: "equals", args: [`--user-data-dir=${join(homedir(), "chosen")}`] },
		{
			form: "two-argument",
			args: ["--user-data-dir", join(homedir(), "chosen")],
		},
	])(
		"honors the $form profile switch and preserves PRISMALENS_HOME",
		({ args }) => {
			expect(
				resolveDesktopHome({ PRISMALENS_HOME: set }, process.platform, true, [
					join(homedir(), "app"),
					...args,
				]),
			).toEqual({ home: set, profile: null });
		},
	);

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
