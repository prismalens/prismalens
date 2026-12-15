// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 921 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
let runId: string;
let head: string;

beforeAll(async () => {
	await pl.boot();
	const project = await pl.api<{ id: string }>("/repositories/source", {
		method: "POST",
		body: { source: pl.localRepo("books") },
	});
	const { investigationId } = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: {
			subject: { kind: "project", repositoryId: project.id },
			text: "fake-session:success Read README.md",
		},
	});
	const done = await eventually(
		() => pl.api<{ status: string; workspace?: { repos: { head: string }[] } | null }>(`${threadPath(investigationId)}`),
		(i) => !["pending", "running"].includes(i.status),
		"the run to finish",
		30_000,
	);
	runId = investigationId;
	head = done.workspace?.repos[0]?.head ?? "";
}, 90_000);
afterAll(async () => {
	await pl.dispose();
});

const blobUrl = (id: string, sha: string, path: string) =>
	`${threadPath(id)}/blob?${new URLSearchParams({ sha, path })}`;

describe("Evidence at its revision: GET /threads/:id/blob", () => {
	it("Given a finished run on a folder repo, When the operator opens a file it read, Then the blob at the recorded commit comes back", async () => {
		expect(head).toMatch(/^[0-9a-f]{40}$/);
		const blob = await pl.api<{ state: string; content: string }>(blobUrl(runId, head, "README.md"));
		expect(blob).toMatchObject({ state: "ok", kind: "file", content: "# books\n" });
	});

	it("Without a paired device's cookie, Then the request is refused", async () => {
		const res = await fetch(`${pl.url}/api${blobUrl(runId, head, "README.md")}`, {
			headers: { origin: pl.url },
		});
		expect(res.status).toBe(401);
		expect(await res.text()).not.toContain("# books");
	});

	it("For a run that does not exist, Then it is not found", async () => {
		await expect(
			pl.api(blobUrl("00000000-0000-4000-8000-000000000000", head, "README.md")),
		).rejects.toThrow(/→ 404/);
	});

	it("With a traversal path or an injected sha, Then the request is refused before git", async () => {
		await expect(pl.api(blobUrl(runId, head, "../../etc/passwd"))).rejects.toThrow(/→ 400/);
		await expect(pl.api(blobUrl(runId, "--output=x", "README.md"))).rejects.toThrow(/→ 400/);
		await expect(pl.api(blobUrl(runId, "HEAD", "README.md"))).rejects.toThrow(/→ 400/);
	});

	it("With a commit this run never recorded, Then the request is refused", async () => {
		const other = "0123456789abcdef0123456789abcdef01234567";
		await expect(pl.api(blobUrl(runId, other, "README.md"))).rejects.toThrow(/→ 400/);
	});

	it("For a file that was never committed, Then it reads as not retained", async () => {
		const blob = await pl.api(blobUrl(runId, head, "scratch.txt"));
		expect(blob).toMatchObject({ state: "unavailable", reason: "not-retained" });
	});
});
