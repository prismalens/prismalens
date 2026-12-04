// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { ProjectIconsFeed } from "./ProjectIconsFeed";

describe("ProjectIconsFeed", () => {
	it("calls onIcons with a map of repository id to iconUrl when hostImages is true", async () => {
		const onIcons = vi.fn<(icons: ReadonlyMap<string, string>) => void>();
		await renderWithApp(<ProjectIconsFeed onIcons={onIcons} />, {
			api: {
				"repositories.list": {
					data: [
						{ id: "r1", iconUrl: "https://x/one.png" },
						{ id: "r2", iconUrl: null },
						{ id: "r3", iconUrl: "https://x/three.png" },
					],
					total: 3,
				},
				"sources.overview": {
					sources: [],
					gitHosts: [],
					hostImages: true,
				},
			},
		});

		await vi.waitFor(() => {
			const last = onIcons.mock.calls.at(-1)?.[0];
			expect(last ? Array.from(last.entries()) : []).toEqual([
				["r1", "https://x/one.png"],
				["r3", "https://x/three.png"],
			]);
		});
	});

	it("calls onIcons with an empty map when hostImages is false", async () => {
		const onIcons = vi.fn<(icons: ReadonlyMap<string, string>) => void>();
		const app = await renderWithApp(<ProjectIconsFeed onIcons={onIcons} />, {
			api: {
				"repositories.list": {
					data: [{ id: "r1", iconUrl: "https://x/one.png" }],
					total: 1,
				},
				"sources.overview": {
					sources: [],
					gitHosts: [],
					hostImages: false,
				},
			},
		});

		await vi.waitFor(() => {
			expect(app.calls).toContain("repositories.list");
			expect(app.calls).toContain("sources.overview");
			const last = onIcons.mock.calls.at(-1)?.[0];
			expect(last ? Array.from(last.entries()) : null).toEqual([]);
		});
	});
});
