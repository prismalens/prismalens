// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createPairingLink,
	OPERATOR_SCOPES,
	prismaPairingStore,
} from "../../src/host/auth/index.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });

const pl = new ScenarioApp({ mcp: true });
let cookie = "";

beforeAll(async () => {
	await pl.boot();
	// OpenCode: Claude Code and Codex ask through their own question tool instead.
	await pl.api("/settings/harness", {
		method: "PATCH",
		body: { harness: "opencode" },
	});
	cookie = await pairCookie();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

/** Pairs a second owner's browser and keeps its cookie alone. */
async function pairCookie(): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "browser",
		scopes: OPERATOR_SCOPES,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "browser" }),
	});
	const set = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !set)
		throw new Error(`pairing failed: ${res.status}`);
	return set.split(";")[0] ?? "";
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

	it("Given only the cookie, When it answers a waiting ask, Then it is refused and the ask still waits", async () => {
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
	});

	it("Given only the cookie, When it changes the update settings, Then it is refused and the setting is unchanged", async () => {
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
	});

	it("Given only the cookie, When it reads the open asks, Then it is answered", async () => {
		const res = await call("GET", "/threads/asks", { cookie });
		expect(res.status).toBe(200);
	});
});
