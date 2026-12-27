// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, DEVICE_KEY_HEADER } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPairingLink,
	hashToken,
	OPERATOR_SCOPES,
	prismaPairingStore,
} from "../../src/host/auth/index.js";
import { type DeviceHeaders, redeem } from "./support/device.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const pl = new ScenarioApp({ mcp: true });
let device: DeviceHeaders;
let cookie = "";

beforeAll(async () => {
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "opencode" },
	});
	device = await pairBrowser();
	cookie = device.cookie;
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

/** Pairs a second owner's browser. */
async function pairBrowser(): Promise<DeviceHeaders> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "browser",
		scopes: OPERATOR_SCOPES,
	});
	return redeem(pl.url, link.token, "browser");
}

/** The device as a version without keys left it: paired, and never told a key. */
async function pairedBeforeKeys(): Promise<{ cookie: string; id: string }> {
	const { cookie } = await pairBrowser();
	const token = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
	const { id } = await (await pl.prisma()).deviceSession.update({
		where: { tokenHash: hashToken(token) },
		data: { keyedAt: null },
	});
	return { cookie, id };
}

const call = (
	method: string,
	path: string,
	headers: Record<string, string>,
	body?: unknown,
) =>
	fetch(`${pl.url}/api${path}`, {
		method,
		headers: {
			"content-type": "application/json",
			origin: pl.url,
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});

async function refusal(res: Response) {
	const body = (await res.json()) as {
		code?: string;
		data?: { reason?: string };
	};
	return { status: res.status, code: body.code, reason: body.data?.reason };
}

const KEY_ASKED = { status: 403, code: "FORBIDDEN", reason: "device-key" };
const START = { subject: { kind: "none" }, text: "hello" };

const threadIds = async () =>
	(
		await (await pl.prisma()).thread.findMany({
			select: { id: true },
			orderBy: { id: "asc" },
		})
	).map((t) => t.id);

const events = async (id: string) =>
	(
		await pl.api<{ events: CanonicalEvent[] }>(
			`${threadPath(id)}/events?limit=200`,
		)
	).events;

describe("A device's key goes with every action", () => {
	it("Given only the cookie, When it starts a thread, Then it is refused and no thread is added", async () => {
		const before = await threadIds();
		const res = await call("POST", "/threads", { cookie }, START);
		expect.soft(await refusal(res)).toEqual(KEY_ASKED);
		expect(await threadIds()).toEqual(before);
	});

	it("Given only the token as a Bearer, When it starts a thread, Then it is refused and no thread is added", async () => {
		const token = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
		const before = await threadIds();
		const res = await call(
			"POST",
			"/threads",
			{ authorization: `Bearer ${token}` },
			START,
		);
		expect.soft(await refusal(res)).toEqual(KEY_ASKED);
		expect(await threadIds()).toEqual(before);
	});

	it("Given only the cookie, When it answers a waiting ask, Then it is refused and the ask still waits, until its key comes too", async () => {
		const id = await pl.startChat("fake-session:ask-user atlas");
		const ask = await eventually(
			async () =>
				(await events(id)).flatMap((e) =>
					e.kind === "ask_opened" ? [e.ask] : [],
				)[0],
			(a) => a?.kind === "question",
			"the agent's question",
			60_000,
		);
		const res = await call(
			"POST",
			`${threadPath(id)}/asks/${ask?.askId}`,
			{ cookie },
			{
				answer: { kind: "question", answers: { q1: { options: ["o2"] } } },
			},
		);
		expect.soft(await refusal(res)).toEqual(KEY_ASKED);
		const { asks } = await pl.api<{
			asks: { ask: { askId: string; threadId: string }; ended?: boolean }[];
		}>("/threads/asks");
		expect(
			asks
				.filter((a) => a.ask.threadId === id && !a.ended)
				.map((a) => a.ask.askId),
		).toEqual([ask?.askId]);

		const answered = await call(
			"POST",
			`${threadPath(id)}/asks/${ask?.askId}`,
			device,
			{
				answer: { kind: "question", answers: { q1: { options: ["o2"] } } },
			},
		);
		expect(answered.status).toBe(200);
	});

	it("Given only the cookie, When it changes the update settings, Then it is refused and the setting is unchanged, until its key comes too", async () => {
		const stored = async () =>
			(
				await (await pl.prisma()).setting.findUnique({
					where: { key: "update.prefs" },
				})
			)?.value ?? null;
		expect(await stored()).toBeNull();
		const res = await call(
			"PUT",
			"/settings/update",
			{ cookie },
			{ autoInstall: "idle", checkForUpdates: false },
		);
		expect.soft(await refusal(res)).toEqual(KEY_ASKED);
		expect(await stored()).toBeNull();

		const kept = await call("PUT", "/settings/update", device, {
			autoInstall: "idle",
			checkForUpdates: false,
		});
		expect(kept.status).toBe(200);
		expect(JSON.parse((await stored()) ?? "null")).toMatchObject({
			autoInstall: "idle",
			checkForUpdates: false,
		});
	});

	it("Given only the cookie, When it reads the open asks, Then it is answered", async () => {
		const res = await call("GET", "/threads/asks", { cookie });
		expect(res.status).toBe(200);
	});

	it("Given the cookie and the key, When it starts a thread, Then one thread is added", async () => {
		const before = await threadIds();
		const res = await call("POST", "/threads", device, START);
		expect(res.status).toBe(200);
		const { threadId } = (await res.json()) as { threadId: string };
		expect(await threadIds()).toEqual([...before, threadId].sort());
	});

	it("Given the cookie and another device's key, When it starts a thread, Then it is refused and no thread is added", async () => {
		const other = await pairBrowser();
		const before = await threadIds();
		const res = await call(
			"POST",
			"/threads",
			{ ...other, cookie },
			START,
		);
		expect.soft(await refusal(res)).toEqual(KEY_ASKED);
		expect(await threadIds()).toEqual(before);
	});

	it("Given a device paired with its key, When its cookie asks for the key, Then it is refused", async () => {
		expect(
			await refusal(await call("POST", "/pairing/key", { cookie })),
		).toEqual(KEY_ASKED);
	});

	it("Given a device paired before keys, When it asks, Then it gets its key until the first use, and that key goes on working", async () => {
		const { cookie: old } = await pairedBeforeKeys();
		const ask = () => call("POST", "/pairing/key", { cookie: old });
		const first = (await (await ask()).json()) as { deviceKey: string };
		expect(await (await ask()).json()).toEqual(first);

		const act = async () =>
			(
				await call(
					"GET",
					"/pairing/devices",
					{ cookie: old, [DEVICE_KEY_HEADER]: first.deviceKey },
				)
			).status;
		expect(await act()).toBe(200);
		expect(await refusal(await ask())).toEqual(KEY_ASKED);
		expect(await act()).toBe(200);
	});

	it("Given a browser that pairs again, When it opens the new link, Then its old device is unpaired and its notifications go to the new one", async () => {
		const { cookie: old, id } = await pairedBeforeKeys();
		const db = await pl.prisma();
		const sub = await db.pushSubscription.create({
			data: {
				deviceId: id,
				endpoint: "https://push.example.test/again",
				p256dh: "p",
				auth: "a",
			},
		});
		const link = await createPairingLink(prismaPairingStore(db), {
			label: "browser",
			scopes: OPERATOR_SCOPES,
		});
		const res = await call(
			"POST",
			"/pairing/redeem",
			{ cookie: old },
			{ token: link.token, name: "browser" },
		);
		const { device: again } = (await res.json()) as { device: { id: string } };

		expect((await call("GET", "/threads/asks", { cookie: old })).status).toBe(
			401,
		);
		expect(
			await db.pushSubscription.findUnique({
				where: { id: sub.id },
				select: { deviceId: true },
			}),
		).toEqual({ deviceId: again.id });
	});
});
