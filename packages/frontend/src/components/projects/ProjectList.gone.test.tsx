// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { ProjectList } from "./ProjectList";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, ...props }: { children?: ReactNode }) => (
		<a href="/" data-testid={(props as Record<string, string>)["data-testid"]}>
			{children}
		</a>
	),
	useNavigate: () => () => {},
}));
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));

describe("Settings → Projects", () => {
	it('says "Folder gone" on the missing project\'s row only', async () => {
		const row = (n: number, fullName: string, missing: boolean) => ({
			id: `00000000-0000-4000-8000-00000000000${n}`,
			fullName,
			url: `C:/work/${fullName}`,
			subPath: null,
			iconUrl: null,
			syncBranch: "main",
			sourceKind: "folder",
			plain: false,
			missing,
		});
		const app = await renderWithApp(<ProjectList />, {
			api: {
				"repositories.list": {
					data: [row(1, "shop", true), row(2, "billing", false)],
					total: 2,
					limit: 100,
					offset: 0,
				},
			},
		});
		const rows = () =>
			Array.from(
				app.container.querySelectorAll('[data-testid="project-row"]'),
				(r) =>
					r.querySelector('[data-testid="project-row-missing"]')?.textContent ??
					null,
			);
		await vi.waitFor(async () => {
			await act(async () => {
				await new Promise((r) => setTimeout(r, 0));
			});
			expect(rows()).toEqual(["Folder gone", null]);
		});
	});
});
