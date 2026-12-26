// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import { appearanceTemporaryTabs } from "@/components/settings/appearance.settings";
import { TEMPORARY_TABS_KEY, temporaryTabs } from "./glances";

beforeEach(() => localStorage.clear());

describe("temporary tabs", () => {
	it("reads the key the appearance.temporaryTabs setting is stored under", () => {
		expect(appearanceTemporaryTabs.store).toMatchObject({
			path: `values.${TEMPORARY_TABS_KEY}`,
		});
	});

	it.each([
		["unset", null, true],
		["on", "on", true],
		["off", "off", false],
	])("is on unless set off: %s", (_, stored, on) => {
		localStorage.setItem(TEMPORARY_TABS_KEY, stored ?? "");
		if (stored === null) localStorage.removeItem(TEMPORARY_TABS_KEY);
		expect(temporaryTabs()).toBe(on);
	});
});
