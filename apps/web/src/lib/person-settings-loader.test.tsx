// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	notifyManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Values = Record<string, string>;
const { reads, saves, get, KEY } = vi.hoisted(() => {
	const reads: Array<(values: Record<string, string>) => void> = [];
	return {
		reads,
		saves: [] as Array<{
			values: Record<string, string>;
			done: () => void;
		}>,
		get: () =>
			new Promise<{ values: Record<string, string> }>((answer) => {
				reads.push((values) => answer({ values }));
			}),
		KEY: ["person"],
	};
});
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		settings: {
			person: {
				get: {
					queryKey: () => KEY,
					queryOptions: () => ({ queryKey: KEY, queryFn: get }),
					call: get,
				},
				update: {
					call: ({ values }: { values: Record<string, string> }) =>
						new Promise<void>((done) => {
							saves.push({ values: { ...values }, done });
						}),
				},
			},
		},
	},
}));

// By default a query tells React on its own timer, which can fire after `act` has returned.
notifyManager.setScheduler((tell) => tell());

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const answerRead = async (values: Values) => {
	reads.shift()?.(values);
	await settle();
};
const write = async (key: string, value: string) => {
	page.writePersonSetting(key, value);
	const save = saves.shift();
	save?.done();
	await settle();
	return save?.values;
};

// A fresh page each time: whether the server's copy has been read is the module's own state.
let page: typeof import("./person-settings");
const Loader = () => {
	page.usePersonSettingsLoader();
	return null;
};

let client: QueryClient;
let root: Root;
beforeEach(async () => {
	window.localStorage.clear();
	vi.resetModules();
	page = await import("./person-settings");
	client = new QueryClient();
	root = createRoot(document.createElement("div"));
	await act(async () =>
		root.render(
			createElement(QueryClientProvider, { client }, createElement(Loader)),
		),
	);
	expect(reads).toHaveLength(1);
});
afterEach(async () => {
	await act(async () => root.unmount());
	client.clear();
	reads.length = 0;
	saves.length = 0;
});

it("keeps a reset saved while an older read was on its way, and takes that read's other settings", async () => {
	await answerRead({ "pl.transcriptView": "standard" });
	await act(async () => {
		void client.invalidateQueries({ queryKey: KEY });
	});
	await write("pl.panelWidth", "470");
	await write("pl.panelWidth", "");
	await answerRead({ "pl.panelWidth": "470", "pl.transcriptView": "full" });

	await vi.waitFor(() =>
		expect(page.readPersonSetting("pl.transcriptView")).toBe("full"),
	);
	expect(page.readPersonSetting("pl.panelWidth")).toBe("");
	expect(await write("pl.density", "roomy")).toEqual({
		"pl.panelWidth": "",
		"pl.transcriptView": "full",
		"pl.density": "roomy",
	});
});

it("takes another device's value from a read that began after the save", async () => {
	await answerRead({});
	await write("pl.panelWidth", "");
	await act(async () => {
		void client.invalidateQueries({ queryKey: KEY });
	});
	await answerRead({ "pl.panelWidth": "500" });

	await vi.waitFor(() =>
		expect(page.readPersonSetting("pl.panelWidth")).toBe("500"),
	);
});

it("saves an early change once the loader's read lands while the save's own read is still waiting", async () => {
	page.writePersonSetting("pl.panelWidth", "470");
	page.writePersonSetting("pl.panelWidth", "520");
	expect(reads).toHaveLength(2);
	await answerRead({ "pl.transcriptView": "full" });

	expect(reads).toHaveLength(1);
	expect(saves.map((s) => s.values)).toEqual([
		{ "pl.panelWidth": "520", "pl.transcriptView": "full" },
	]);
});
