// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it } from "vitest";
import { dockFor } from "./details";

afterEach(() => {
	document.documentElement.removeAttribute("style");
});

describe("dockFor", () => {
	it("docks only while the transcript keeps 560 px beside the box and its gap", () => {
		expect(dockFor(856, 280)).toBe("docked");
		expect(dockFor(855, 280)).toBe("button");
	});

	it("takes the box's width from the --box-w token", () => {
		document.documentElement.style.setProperty("--box-w", "300px");
		expect(dockFor(876)).toBe("docked");
		expect(dockFor(875)).toBe("button");
	});
});
