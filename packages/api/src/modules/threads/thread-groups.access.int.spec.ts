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
	// A minute apart, each newer than the one before it, so the order a drag starts from is never a tie.
	const thread = async (minute: number, pinnedAt: Date | null = null) =>
		(
			await prisma.investigation.create({
				data: {
					kind: "chat",
					status: "completed",
					lastTurnOutcome: "answered",
					title: "T",
					autoSettle: "never",
					lastVisitedAt: new Date("2099-01-01T00:00:00.000Z"),
					createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
					lastActivityAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
					groupId: group.id,
					pinnedAt,
				},
			})
		).id;
	return { group: group.id, a: await thread(1), b: await thread(2), pinned: await thread(3, new Date()), pinnedToo: await thread(4, new Date()) };
}
type Seeded = Awaited<ReturnType<typeof seed>>;
type Request = [method: string, path: string, body?: unknown];

const drag = (s: Seeded) => post<ThreadOrderResponse>("/thread-groups/assign", { threadIds: [s.a], groupId: s.group, beforeId: s.b });

async function groupNow(id: string) {
	const prisma = await pl.prisma();
	const found = await prisma.threadGroup.findUnique({ where: { id }, select: { name: true, parentGroupId: true } });
	return found ? [found.name, found.parentGroupId] : null;
}

/** One stored field of the group's four threads: the two unpinned, then the two pinned. */
async function fieldOf(s: Seeded, field: "groupId" | "listPosition" | "pinPosition" | "settledAt") {
	const prisma = await pl.prisma();
	const rows = await prisma.investigation.findMany({ where: { id: { in: [s.a, s.b, s.pinned, s.pinnedToo] } } });
	return [s.a, s.b, s.pinned, s.pinnedToo].map((id) => rows.find((r) => r.id === id)?.[field]);
}

/** One request each route accepts from a device that may operate, and what that request leaves stored. */
const ROUTES: Array<[string, (s: Seeded) => Request | Promise<Request>, (s: Seeded, request: Request) => Promise<void>]> = [
	["POST /thread-groups", () => ["POST", "/thread-groups", { name: "Made" }], async () => {
		const prisma = await pl.prisma();
		expect(await prisma.threadGroup.findMany({ where: { name: "Made" }, select: { parentGroupId: true } })).toEqual([{ parentGroupId: null }]);
	}],
	["PATCH /thread-groups/:id", (s) => ["PATCH", `/thread-groups/${s.group}`, { name: "Renamed" }], async (s) => {
		expect(await groupNow(s.group)).toEqual(["Renamed", null]);
	}],
	["POST /thread-groups/:id/move", async (s) => {
		const { group } = await post<{ group: ThreadGroupInfo }>("/thread-groups", { name: "Parent" });
		return ["POST", `/thread-groups/${s.group}/move`, { parentGroupId: group.id }];
	}, async (s, [, , body]) => {
		expect(await groupNow(s.group)).toEqual(["Seeded", (body as { parentGroupId: string }).parentGroupId]);
	}],
	["POST /thread-groups/assign", (s) => ["POST", "/thread-groups/assign", { threadIds: [s.a], groupId: null }], async (s) => {
		expect(await fieldOf(s, "groupId")).toEqual([null, s.group, s.group, s.group]);
		expect(await fieldOf(s, "listPosition")).toEqual([null, null, null, null]);
	}],
	["POST /thread-groups/pin-order", (s) => ["POST", "/thread-groups/pin-order", { threadId: s.pinned, beforeId: s.pinnedToo }], async (s) => {
		const [, , pinned, pinnedToo] = (await fieldOf(s, "pinPosition")) as number[];
		expect([typeof pinned, typeof pinnedToo]).toEqual(["number", "number"]);
		expect(pinned).toBeLessThan(pinnedToo as number);
	}],
	["POST /thread-groups/unorder", async (s) => {
		await drag(s);
		return ["POST", "/thread-groups/unorder", { list: s.group }];
	}, async (s) => {
		expect(await fieldOf(s, "listPosition")).toEqual([null, null, null, null]);
	}],
	["POST /thread-groups/undo", async (s) => ["POST", "/thread-groups/undo", { undo: (await drag(s)).undo }], async (s) => {
		expect(await fieldOf(s, "listPosition")).toEqual([null, null, null, null]);
		expect(await fieldOf(s, "groupId")).toEqual(Array(4).fill(s.group));
	}],
	["DELETE /thread-groups/:id", (s) => ["DELETE", `/thread-groups/${s.group}`], async (s) => {
		expect(await groupNow(s.group)).toBeNull();
		expect(await fieldOf(s, "groupId")).toEqual([null, null, null, null]);
	}],
	["POST /thread-groups/restore", async (s) => [
		"POST",
		"/thread-groups/restore",
		{ restore: (await pl.api<{ restore: string }>(`/thread-groups/${s.group}`, { method: "DELETE" })).restore },
	], async (s) => {
		expect(await groupNow(s.group)).toEqual(["Seeded", null]);
		expect(await fieldOf(s, "groupId")).toEqual(Array(4).fill(s.group));
	}],
	["POST /thread-groups/:id/settle", (s) => ["POST", `/thread-groups/${s.group}/settle`, {}], async (s) => {
		const [a, b, ...pinned] = await fieldOf(s, "settledAt");
		expect(a).toEqual(expect.any(Date));
		expect([b, ...pinned]).toEqual([a, null, null]);
	}],
	["POST /thread-groups/unsettle", async (s) => [
		"POST",
		"/thread-groups/unsettle",
		{ settled: (await post<SettleGroupResponse>(`/thread-groups/${s.group}/settle`, {})).settled },
	], async (s) => {
		expect(await fieldOf(s, "settledAt")).toEqual([null, null, null, null]);
	}],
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

it.each(ROUTES)("%s is refused for a device that may only view and answer, which changes nothing, and done for one that may operate", async (_route, request, leaves) => {
	const s = await seed();
	const ready = await request(s);
	const before = await stored();

	const refused = await send(viewer, ready);
	const { message } = (await refused.json()) as { message?: string };
	expect([refused.status, message]).toEqual([403, "This device can view and answer, not arrange threads."]);
	expect(await stored()).toEqual(before);

	expect((await send(operator, ready)).status).toBe(200);
	expect(await stored()).not.toEqual(before);
	await leaves(s, ready);
});

it("GET /thread-groups answers a device that may only view and answer", async () => {
	expect((await send(viewer, ["GET", "/thread-groups"])).status).toBe(200);
});
