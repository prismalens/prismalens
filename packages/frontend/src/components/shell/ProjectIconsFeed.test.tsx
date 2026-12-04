// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { allRepositoriesOptions } from "@/lib/api/hooks/use-repositories-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { renderWithApp } from "@/test/render";
import { ProjectIconsFeed } from "./ProjectIconsFeed";

const repositoriesQueryKey = allRepositoriesOptions().queryKey;
const sourcesOverviewQueryKey = orpc.sources.overview.queryOptions({
	input: {},
}).queryKey;

async function waitForSettled(queryClient: QueryClient) {
	await vi.waitFor(() => {
		expect(queryClient.getQueryState(repositoriesQueryKey)?.status).toBe(
			"success",
		);
		expect(queryClient.getQueryState(sourcesOverviewQueryKey)?.status).toBe(
			"success",
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

describe("ProjectIconsFeed", () => {
	it("calls onIcons with a map of repository id to iconUrl when hostImages is true", async () => {
		const onIcons = vi.fn<(icons: ReadonlyMap<string, string>) => void>();
		const app = await renderWithApp(<ProjectIconsFeed onIcons={onIcons} />, {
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

		await waitForSettled(app.queryClient);

		expect(onIcons.mock.calls.at(-1)?.[0]).toEqual(
			new Map([
				["r1", "https://x/one.png"],
				["r3", "https://x/three.png"],
			]),
		);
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

		await waitForSettled(app.queryClient);

		expect(onIcons.mock.calls.at(-1)?.[0]).toEqual(new Map());
		expect(onIcons.mock.calls.filter(([icons]) => icons.size > 0)).toEqual([]);
	});
});
