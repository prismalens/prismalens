// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PERSON_SETTING_KEYS } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { allSettings } from "@/components/kit/registry";
import { PANEL_WIDTH_KEY } from "@/lib/person-settings";
import { appearancePanelWidth } from "./appearance.settings";

describe("the settings kept per person", () => {
	it("are exactly the keys any paired device may write", () => {
		const registered = allSettings().flatMap((s) =>
			!("nav" in s) && s.scope === "person" && s.store.kind === "settings" ? [`${s.store.key} ${s.store.path}`] : [],
		);
		expect(registered.sort()).toEqual(PERSON_SETTING_KEYS.map((k) => `ui.person values.${k}`).sort());
	});
});

describe("appearancePanelWidth", () => {
	it("stores under the key the panel shell reads at first paint", () => {
		expect(appearancePanelWidth.store.path).toBe("values.pl.panelWidth");
		expect(PANEL_WIDTH_KEY).toBe("pl.panelWidth");
	});
});
