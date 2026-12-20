// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	backTarget,
	inSettings,
} from "./use-back";

const at = (...hrefs: string[]) =>
	hrefs.map((href) => ({ href, pathname: href.split("?")[0] ?? href }));

describe("backTarget", () => {
	it("Settings goes back to where it was opened from, else Home", () => {
		const trail = at("/threads/1", "/settings", "/settings?tab=devices");
		expect(backTarget(inSettings, "/new", trail)).toBe("/threads/1");
		expect(backTarget(inSettings, "/new", at("/settings?tab=devices"))).toBe(
			"/new",
		);
	});
});
