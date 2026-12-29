// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, expect, it, vi } from "vitest";

type Values = Record<string, string>;
const { reads, saves } = vi.hoisted(() => ({
	reads: [] as Array<{ answer: (v: Record<string, string>) => void; fail: () => void }>,
	saves: [] as Array<{ values: Record<string, string>; done: () => void; fail: () => void }>,
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		settings: {
			person: {
				get: {
					call: () =>
						new Promise((answer, fail) => {
							reads.push({
								answer: (values) => answer({ values }),
								fail: () => fail(new Error("offline")),
							});
						}),
				},
				update: {
					call: ({ values }: { values: Values }) =>
						new Promise<void>((done, fail) => {
							saves.push({
								values: { ...values },
								done,
								fail: () => fail(new Error("offline")),
							});
						}),
				},
			},
		},
	},
}));

const flush = () => new Promise((r) => setTimeout(r, 0));
const sent = () => saves.map((s) => s.values);

// A fresh page each time: whether the server's copy has been read is the module's own state.
let page: typeof import("./person-settings");
beforeEach(async () => {
	reads.length = 0;
	saves.length = 0;
	window.localStorage.clear();
	vi.resetModules();
	page = await import("./person-settings");
});

it("shows early changes at once and sends one save, with the latest of them and the person's other settings, after the read", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	page.writePersonSetting("pl.panelWidth", "520");
	expect(page.readPersonSetting("pl.panelWidth")).toBe("520");
	await flush();
	expect(sent()).toEqual([]);

	page.writePersonSetting("pl.panelWidth", "560");
	reads[0]?.answer({ "pl.panelWidth": "430", "pl.transcriptView": "full" });
	await flush();
	expect(reads).toHaveLength(1);
	expect(sent()).toEqual([
		{ "pl.panelWidth": "560", "pl.transcriptView": "full" },
	]);
	expect(page.readPersonSetting("pl.panelWidth")).toBe("560");
	expect(page.readPersonSetting("pl.transcriptView")).toBe("full");

	saves[0]?.done();
	await flush();
	expect(saves).toHaveLength(1);
});

it("saves nothing when the read fails, and the next change reads again and saves both", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	reads[0]?.fail();
	await flush();
	expect(sent()).toEqual([]);
	expect(page.readPersonSetting("pl.panelWidth")).toBe("470");

	page.writePersonSetting("pl.density", "roomy");
	expect(reads).toHaveLength(2);
	reads[1]?.answer({ "pl.transcriptView": "full" });
	await flush();
	expect(sent()).toEqual([
		{
			"pl.panelWidth": "470",
			"pl.density": "roomy",
			"pl.transcriptView": "full",
		},
	]);
});

it("saves a change held back by a failed read once the page's own read lands", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	reads[0]?.fail();
	await flush();

	page.applyPersonSettings({ "pl.transcriptView": "full" });
	expect(sent()).toEqual([
		{ "pl.panelWidth": "470", "pl.transcriptView": "full" },
	]);
});

it("sends a change whose save failed again with the next change, without another read", async () => {
	page.applyPersonSettings({ "pl.transcriptView": "full" });
	page.writePersonSetting("pl.panelWidth", "470");
	saves[0]?.fail();
	await flush();
	page.writePersonSetting("pl.density", "roomy");
	expect(reads).toHaveLength(0);
	expect(sent()[1]).toEqual({
		"pl.panelWidth": "470",
		"pl.density": "roomy",
		"pl.transcriptView": "full",
	});
});

it("still saves when its own read fails after the page's read landed", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	page.applyPersonSettings({ "pl.transcriptView": "full" });
	reads[0]?.fail();
	await flush();
	expect(sent()).toEqual([
		{ "pl.panelWidth": "470", "pl.transcriptView": "full" },
	]);
});

it("saves once the page's read lands when its own read never answers", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	page.applyPersonSettings({ "pl.transcriptView": "full" });
	await flush();
	expect(sent()).toEqual([
		{ "pl.panelWidth": "470", "pl.transcriptView": "full" },
	]);
});

it("keeps what a newer read brought when an older read lands after it", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	page.applyPersonSettings({ "pl.transcriptView": "full" });
	reads[0]?.answer({ "pl.transcriptView": "standard" });
	await flush();
	expect(page.readPersonSetting("pl.transcriptView")).toBe("full");
	expect(sent()).toEqual([
		{ "pl.panelWidth": "470", "pl.transcriptView": "full" },
	]);
});
