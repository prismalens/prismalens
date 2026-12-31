// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, DEVICE_KEY_HEADER } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPairingLink,
	OPERATOR_SCOPES,
	prismaPairingStore,
	READ_SCOPE,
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

	it("Given a paired browser with and without its key, When it asks who it is, Then each is told which", async () => {
		const asked = async (headers: Record<string, string>) =>
			(
				(await (await call("GET", "/operator/whoami", headers)).json()) as {
					deviceKey?: string;
				}
			).deviceKey;
		expect([
			await asked({ ...device }),
			await asked({ cookie }),
			await asked({}),
		]).toEqual(["held", "missing", undefined]);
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

	const fresh = async (scopes: readonly string[]) =>
		createPairingLink(prismaPairingStore(await pl.prisma()), {
			label: "again",
			scopes,
		});
	const used = async (id: string) =>
		(
			await (await pl.prisma()).pairingLink.findUniqueOrThrow({
				where: { id },
			})
		).usedAt !== null;

	it("Given the host's browser without its key, When it spends a fresh operator link, Then it gets its own key back", async () => {
		const link = await fresh(OPERATOR_SCOPES);
		const res = await call(
			"POST",
			"/terminal/key",
			{ cookie },
			{ token: link.token },
		);
		expect(res.status).toBe(200);
		const { deviceKey } = (await res.json()) as { deviceKey: string };
		expect(deviceKey).toBe(device[DEVICE_KEY_HEADER]);
		expect(await used(link.id)).toBe(true);
	});

	it("Given the host's browser without its key, When it opens a phone's link, Then it is refused and the link stays unused", async () => {
		const link = await fresh([READ_SCOPE]);
		const res = await call(
			"POST",
			"/terminal/key",
			{ cookie },
			{ token: link.token },
		);
		expect(await refusal(res)).toEqual({
			status: 400,
			code: "BAD_REQUEST",
			reason: "invalid",
		});
		expect(await used(link.id)).toBe(false);
	});
});
