// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { boxFaults, lookFaults } from "./ui-measure.mjs";

describe("one look and one order across a run", () => {
	it("names a state whose colour differs between two pages of one theme, not between themes", () => {
		const page = (colour: string) => ({ looks: { failed: [colour] } });
		expect(
			lookFaults({
				"home-1280-dark": page("red"),
				"home-1280-light": page("crimson"),
				"thread-1280-dark": page("pink"),
			}),
		).toEqual(["dark failed: red on home-1280-dark, pink on thread-1280-dark"]);
	});

	it("leaves two colours on one page to that page's own fault", () => {
		const page = (...colours: string[]) => ({ looks: { failed: colours } });
		const report = {
			"home-1280-dark": page("red", "pink"),
			"thread-1280-dark": page("red"),
			"settings-1280-dark": page("blue"),
		};
		expect(lookFaults(report)).toEqual([
			"dark failed: red on thread-1280-dark, blue on settings-1280-dark",
		]);
	});

	it("names the shot whose box has its blocks in another order, and passes over one with fewer or none", () => {
		const box = (...boxBlocks: string[]) => ({ boxBlocks });
		expect(
			boxFaults({
				home: box(),
				one: box("workspace", "code"),
				two: box("workspace", "code"),
				chat: box("workspace", "agents"),
				busy: box("workspace", "code", "agents"),
			}),
		).toEqual([]);
		expect(
			boxFaults({
				chat: box("agents", "workspace"),
				one: box("workspace", "code", "agents"),
			}),
		).toEqual([
			"chat box: agents, workspace, but one has workspace, code, agents",
		]);
	});
});
