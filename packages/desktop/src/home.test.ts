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

	it("an app run from source gets the checkout's dev home and a profile inside it", () => {
		const home = devHome(homedir(), sourceCheckout() as string);
		expect(resolveDesktopHome({}, process.platform, false)).toEqual({
			home,
			profile: join(home, "desktop"),
		});
	});

	it("returns the refusal for the retired variable instead of throwing", () => {
		expect(
			resolveDesktopHome(
				{ PRISMALENS_WORKSPACE_DIR: set },
				process.platform,
				true,
			),
		).toEqual({
			refused: `PRISMALENS_WORKSPACE_DIR was replaced by PRISMALENS_HOME in 0.6.0; set PRISMALENS_HOME=${set} (a 0.5.x workspace there is not opened by 0.6.0)`,
		});
	});
});
