// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act, useCallback, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ProjectFaces } from "@/components/shell/RowLines";
import { allRepositoriesOptions } from "@/lib/api/hooks/use-repositories-orpc";
import { orpc } from "@/lib/api/orpc-client";
import { renderWithApp } from "@/test/render";
import { ProjectIconsFeed } from "./ProjectIconsFeed";

const repositoriesQueryKey = allRepositoriesOptions(new QueryClient()).queryKey;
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

/** Keeps what it is handed in state, as the list's row providers do. */
function StoringParent({ handed }: { handed: ProjectFaces[] }) {
	const [, setIcons] = useState<ProjectFaces | null>(null);
	const onIcons = useCallback(
		(icons: ProjectFaces) => {
			handed.push(icons);
			// Stops storing, so a feed that hands a new map each render fails and cannot hang.
			if (handed.length <= 5) setIcons(icons);
		},
		[handed],
	);
	return <ProjectIconsFeed onIcons={onIcons} />;
}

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

	it("hands a parent that stores it one empty map when the projects cannot be read", async () => {
		const handed: ProjectFaces[] = [];
		const app = await renderWithApp(<StoringParent handed={handed} />, {
			api: {
				"repositories.list": () => {
					throw new Error("offline");
				},
				"sources.hostImages": { enabled: true },
			},
		});
		const later = () =>
			act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});
		await vi.waitFor(() => {
			expect(app.queryClient.getQueryState(repositoriesQueryKey)?.status).toBe(
				"error",
			);
			expect(app.queryClient.getQueryState(hostImagesQueryKey)?.status).toBe(
				"success",
			);
		});
		await later();

		expect(handed).toHaveLength(1);
		expect(handed[0]).toEqual(new Map());
		await later();
		expect(handed).toHaveLength(1);
	});

	it("hands nothing up until the last page of projects is in", async () => {
		let release = () => {};
		const second = new Promise<void>((resolve) => {
			release = resolve;
		});
		const onIcons = vi.fn<(icons: ProjectFaces) => void>();
		const app = await renderWithApp(<ProjectIconsFeed onIcons={onIcons} />, {
			api: {
				"repositories.list": async ({ query }) => {
					if (query.offset === "0")
						return { data: [repositories[0]], total: 2 };
					await second;
					return { data: [repositories[2]], total: 2 };
				},
				"sources.hostImages": { enabled: true },
			},
		});
		await vi.waitFor(() =>
			expect(app.calls.filter((c) => c === "repositories.list")).toHaveLength(
				2,
			),
		);
		await waitForSettled(app.queryClient);
		expect(onIcons).not.toHaveBeenCalled();

		await act(async () => release());
		await vi.waitFor(() => expect(onIcons).toHaveBeenCalled());
		expect(onIcons.mock.calls).toEqual([
			[
				new Map<string, object>([
					["r1", { iconUrl: "https://x/one.png", sign: logo }],
					["r3", { iconUrl: "https://x/three.png", sign: picture }],
				]),
			],
		]);
	});
});
