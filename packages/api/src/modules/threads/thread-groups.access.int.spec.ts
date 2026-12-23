// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createPairingLink, DEVICE_SCOPES, OPERATE_SCOPE, prismaPairingStore } from "@prismalens/auth";
import type { SettleGroupResponse, ThreadGroupInfo, ThreadOrderResponse } from "@prismalens/contracts";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 13_000 });

const pl = new ScenarioApp();
let viewer = "";
let operator = "";

beforeAll(async () => {
	await pl.boot();
	viewer = await pairDevice(DEVICE_SCOPES.filter((s) => s !== OPERATE_SCOPE));
	operator = await pairDevice([...DEVICE_SCOPES]);
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

async function pairDevice(scopes: string[]): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "phone", scopes });
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] ?? "";
}

const post = <T>(path: string, body: unknown) => pl.api<T>(path, { method: "POST", body });

/** A group the owner made, with two finished threads and two pinned ones. */
async function seed() {
	const prisma = await pl.prisma();
	const { group } = await post<{ group: ThreadGroupInfo }>("/thread-groups", { name: "Seeded" });
	const thread = async (pinnedAt: Date | null) =>
		(
			await prisma.investigation.create({
				data: {
					kind: "chat",
					status: "completed",
					lastTurnOutcome: "answered",
					title: "T",
					autoSettle: "never",
					lastVisitedAt: new Date("2099-01-01T00:00:00.000Z"),
					lastActivityAt: new Date("2026-01-01T00:00:00.000Z"),
					groupId: group.id,
					pinnedAt,
				},
			})
		).id;
	return { group: group.id, a: await thread(null), b: await thread(null), pinned: await thread(new Date()), pinnedToo: await thread(new Date()) };
}
type Seeded = Awaited<ReturnType<typeof seed>>;
type Request = [method: string, path: string, body?: unknown];

const drag = (s: Seeded) => post<ThreadOrderResponse>("/thread-groups/assign", { threadIds: [s.a], groupId: s.group, beforeId: s.b });

/** One request each route accepts from a device that may operate. */
const ROUTES: Array<[string, (s: Seeded) => Request | Promise<Request>]> = [
	["POST /thread-groups", () => ["POST", "/thread-groups", { name: "Made" }]],
	["PATCH /thread-groups/:id", (s) => ["PATCH", `/thread-groups/${s.group}`, { name: "Renamed" }]],
	["POST /thread-groups/:id/move", async (s) => {
		const { group } = await post<{ group: ThreadGroupInfo }>("/thread-groups", { name: "Parent" });
		return ["POST", `/thread-groups/${s.group}/move`, { parentGroupId: group.id }];
	}],
	["POST /thread-groups/assign", (s) => ["POST", "/thread-groups/assign", { threadIds: [s.a], groupId: null }]],
	["POST /thread-groups/pin-order", (s) => ["POST", "/thread-groups/pin-order", { threadId: s.pinned, beforeId: s.pinnedToo }]],
	["POST /thread-groups/unorder", async (s) => {
		await drag(s);
		return ["POST", "/thread-groups/unorder", { list: s.group }];
	}],
	["POST /thread-groups/undo", async (s) => ["POST", "/thread-groups/undo", { undo: (await drag(s)).undo }]],
	["DELETE /thread-groups/:id", (s) => ["DELETE", `/thread-groups/${s.group}`]],
	["POST /thread-groups/restore", async (s) => [
		"POST",
		"/thread-groups/restore",
		{ restore: (await pl.api<{ restore: string }>(`/thread-groups/${s.group}`, { method: "DELETE" })).restore },
	]],
	["POST /thread-groups/:id/settle", (s) => ["POST", `/thread-groups/${s.group}/settle`, {}]],
	["POST /thread-groups/unsettle", async (s) => [
		"POST",
		"/thread-groups/unsettle",
		{ settled: (await post<SettleGroupResponse>(`/thread-groups/${s.group}/settle`, {})).settled },
	]],
];

const send = (cookie: string, [method, path, body]: Request) =>
	fetch(`${pl.url}/api${path}`, {
		method,
		headers: { "content-type": "application/json", origin: pl.url, cookie },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});

async function stored() {
	const prisma = await pl.prisma();
	return [
		await prisma.threadGroup.findMany({ orderBy: { id: "asc" } }),
		await prisma.investigation.findMany({
			orderBy: { id: "asc" },
			select: { id: true, groupId: true, listPosition: true, pinPosition: true, settledAt: true },
		}),
	];
}

it.each(ROUTES)("%s is refused for a device that may only view and answer, which changes nothing, and done for one that may operate", async (_route, request) => {
	const ready = await request(await seed());
	const before = await stored();

	const refused = await send(viewer, ready);
	const { message } = (await refused.json()) as { message?: string };
	expect([refused.status, message]).toEqual([403, "This device can view and answer, not arrange threads."]);
	expect(await stored()).toEqual(before);

	expect((await send(operator, ready)).status).toBe(200);
	expect(await stored()).not.toEqual(before);
});

it("GET /thread-groups answers a device that may only view and answer", async () => {
	expect((await send(viewer, ["GET", "/thread-groups"])).status).toBe(200);
});
