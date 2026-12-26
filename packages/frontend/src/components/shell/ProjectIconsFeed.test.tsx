// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ProjectFaces } from "@/components/shell/RowLines";
import { allRepositoriesOptions } from "@/lib/api/hooks/use-repositories-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { renderWithApp } from "@/test/render";
import { ProjectIconsFeed } from "./ProjectIconsFeed";

const repositoriesQueryKey = allRepositoriesOptions().queryKey;
const hostImagesQueryKey = orpc.sources.hostImages.queryOptions({
	input: {},
}).queryKey;

async function waitForSettled(queryClient: QueryClient) {
	await vi.waitFor(() => {
		expect(queryClient.getQueryState(repositoriesQueryKey)?.status).toBe(
			"success",
		);
		expect(queryClient.getQueryState(hostImagesQueryKey)?.status).toBe(
			"success",
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

const tone = 2;
const logo = { kind: "logo", tone };
const picture = { kind: "picture", tone };
const repositories = [
	{ id: "r1", iconUrl: "https://x/one.png", sign: logo },
	{ id: "r2", iconUrl: null },
	{ id: "r3", iconUrl: "https://x/three.png", sign: picture },
];

const feed = async (images: boolean) => {
	const onIcons = vi.fn<(icons: ProjectFaces) => void>();
	const app = await renderWithApp(<ProjectIconsFeed onIcons={onIcons} />, {
		api: {
			"repositories.list": { data: repositories, total: 3 },
			"sources.hostImages": { enabled: images },
		},
	});
	await waitForSettled(app.queryClient);
	return onIcons;
};

describe("ProjectIconsFeed", () => {
	it("hands up each project's logo and sign by repository id while images are on", async () => {
		const onIcons = await feed(true);

		expect(onIcons.mock.calls.at(-1)?.[0]).toEqual(
			new Map<string, object>([
				["r1", { iconUrl: "https://x/one.png", sign: logo }],
				["r2", {}],
				["r3", { iconUrl: "https://x/three.png", sign: picture }],
			]),
		);
	});

	it("with images off hands up no found logo, but keeps a picture the person chose", async () => {
		const onIcons = await feed(false);

		expect(onIcons.mock.calls.at(-1)?.[0]).toEqual(
			new Map<string, object>([
				["r1", { sign: logo }],
				["r2", {}],
				["r3", { iconUrl: "https://x/three.png", sign: picture }],
			]),
		);
		expect(
			onIcons.mock.calls.filter(([icons]) => icons.get("r1")?.iconUrl),
		).toEqual([]);
	});
});
