// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

test("the header's Details opens the thread's local folder in the system file manager", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const folder = mkdtempSync(join(tmpdir(), "pl-folder-to-open-"));
	const added = await page.request.post("/api/repositories/source", {
		data: { source: folder },
	});
	expect(added.status(), await added.text()).toBe(200);
	const project = (await added.json()) as { id: string; fullName: string };
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "project", repositoryId: project.id },
			text: "fake-session:success Show a local folder",
			accessLevel: "supervised",
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId } = (await started.json()) as {
		investigationId: string;
	};
	await expect
		.poll(
			async () => {
				const r = await page.request.get(
					`/api/threads/${investigationId}/context`,
				);
				const data = (await r.json()) as {
					machine?: { isHost: boolean };
					workspace?: { cwd: string; layout: string };
				};
				return {
					status: r.status(),
					host: data.machine?.isHost,
					layout: data.workspace?.layout,
					cwd: normalize(data.workspace?.cwd ?? ""),
				};
			},
			{ timeout: 30_000 },
		)
		.toEqual({
			status: 200,
			host: true,
			layout: "folder",
			cwd: normalize(folder),
		});

	const endpoint = `/api/run-workspaces/${investigationId}/open-in-editor`;
	await page.route(
		(url) => url.pathname === endpoint,
		(route) => route.fulfill({ json: { opened: true, editor: "system" } }),
	);
	await visit(page, `/threads/${investigationId}`);
	await page.getByTestId("panel-toggle").click();
	await page.getByTestId("phone-facts").click();
	const place = page.getByRole("dialog").getByTestId("details-place");
	await expect(place.getByTestId("details-place-name")).toHaveText(
		project.fullName,
	);
	await place.getByTestId("details-open-with").click();
	const sent = page.waitForRequest(
		(r) => new URL(r.url()).pathname === endpoint,
	);
	await page.getByTestId("menu-openIn.system").click();
	const request = await sent;
	expect(request.method()).toBe("POST");
	expect(request.postDataJSON()).toEqual({ editor: "system" });
});
