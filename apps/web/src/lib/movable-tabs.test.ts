// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import { appearanceMovableTabs } from "@/components/settings/appearance.settings";
import { MOVABLE_TABS_KEY, movableTabs } from "./movable-tabs";

beforeEach(() => localStorage.clear());

describe("movable tabs", () => {
	it("reads the key the appearance.movableTabs setting is stored under", () => {
		expect(appearanceMovableTabs.store).toMatchObject({
			path: `values.${MOVABLE_TABS_KEY}`,
		});
	});

	it.each([
		["unset", null, false],
		["on", "on", true],
		["off", "off", false],
	])("is off unless set on: %s", (_, stored, on) => {
		if (stored !== null) localStorage.setItem(MOVABLE_TABS_KEY, stored);
		expect(movableTabs()).toBe(on);
	});
});
