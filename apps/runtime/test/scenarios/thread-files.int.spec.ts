// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createPairingLink,
	DEVICE_SCOPES,
	prismaPairingStore,
} from "../../src/host/auth/index.js";
import type { RunWorkspace } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 90_000 });

const pl = new ScenarioApp();
let device = "";

beforeAll(async () => {
	await pl.boot();
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "phone",
		scopes: DEVICE_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	const cookie = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie)
		throw new Error(`pairing failed: ${res.status}`);
	device = cookie.split(";")[0] ?? "";
}, 90_000);
afterAll(() => pl.dispose());

const asDevice = async (path: string) => {
	const res = await fetch(`${pl.url}/api${path}`, {
		headers: { origin: pl.url, cookie: device },
	});
	return { status: res.status, body: await res.json() };
};

async function finished(id: string): Promise<RunWorkspace> {
	await eventually(
		() => pl.thread(id),
		(t) => t.status === "completed",
		"the turn ends",
		60_000,
	);
	const thread = await pl.api<{ workspace: RunWorkspace }>(`/threads/${id}`);
	return thread.workspace;
}

describe("a thread's folder over HTTP", () => {
	it("a thread with no project has its own folder, read alike by the owner and a paired device", async () => {
		const id = await pl.startChat("fake-session:simple hello");
		const { cwd, repos } = await finished(id);
		expect(repos).toEqual([]);
		const ask = (what: string) => `/threads/${id}/files${what}`;
		expect((await asDevice(ask("?root=."))).body).toEqual({
			state: "ok",
			folders: [],
			files: [],
			stamp: null,
		});
		mkdirSync(join(cwd, "plans"), { recursive: true });
		writeFileSync(join(cwd, "plans", "week.md"), "Monday\n");

		const top = await asDevice(ask("?root=."));
		expect(top.status).toBe(200);
		expect(top.body).toMatchObject({ state: "ok", folders: ["plans"] });
		expect(await pl.api(ask("?root=."))).toEqual(top.body);
		expect((await asDevice(ask("?root=.&path=plans"))).body).toMatchObject({
			files: ["week.md"],
		});
		expect(
			(await asDevice(ask("/content?root=.&path=plans%2Fweek.md"))).body,
		).toMatchObject({ state: "ok", contents: "Monday\n" });
		expect((await asDevice(ask("/search?q=week"))).body).toEqual({
			files: [{ root: ".", path: "plans/week.md" }],
			total: 1,
		});
		expect((await asDevice(ask("/edited"))).body).toEqual({ files: [] });
	});

	it("refuses a path that climbs out, and an unknown thread", async () => {
		const id = await pl.startChat("fake-session:simple again");
		await finished(id);
		const climb = await pl.fetchRaw(
			`/threads/${id}/files/content?root=.&path=..%2Fx`,
		);
		expect(climb.status).toBe(400);
		const none = await pl.fetchRaw(
			"/threads/d0111111-1111-4111-8111-111111111111/files?root=.",
		);
		expect(none.status).toBe(404);
	});
});
