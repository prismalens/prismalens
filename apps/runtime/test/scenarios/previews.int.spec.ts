// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One preview no build lists, through the real app: its route, its agent tool and what it
 * keeps running follow the switch a person moves in Settings, Previews.
 */
import type { Preview } from "@prismalens/wire";
import { PL_TOOLS } from "@prismalens/wire/schemas";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { redeem } from "./support/device.js";
import { ScenarioApp } from "./support/scenario-app.js";
import {
	authNames,
	captureErrorLog,
	changeSettingValue,
	followPreview,
	gateAttentionRoutes,
	leaseRunGateway,
	pairingLink,
} from "./support/helpers-projects.js";

const { DEVICE_SCOPES } = await authNames();

vi.setConfig({ testTimeout: 60_000 });

const ID = "test-only" as never;
const TOOL = PL_TOOLS.pl_attachments_list as { preview?: never };
const pl = new ScenarioApp();
const work: string[] = [];

// A build may list previews of its own beside this one.
const own = (all: Preview[]) => all.filter((p) => p.id === ID);
const listed = async () => own(await pl.api<Preview[]>("/previews"));
const turn = async (on: boolean) =>
	own(await pl.api<Preview[]>(`/previews/${ID}`, { method: "PUT", body: { on } }));
const store = async (value: string) =>
	changeSettingValue(pl, `preview.${ID}`, value);

async function answer(path: string) {
	const res = await pl.fetchRaw(path);
	const body = (await res.json()) as { code?: string; message?: string };
	return res.status === 200 ? 200 : [res.status, body.code, body.message];
}
const HIDDEN = [404, "NOT_FOUND", "This isn't available."];

const UNKNOWN = "Unknown tool: pl_attachments_list";

/** A run's gateway, asked the way its agent asks. */
async function agent(runId: string) {
	const lease = await leaseRunGateway(pl, runId);
	const rpc = async (method: string, params: object) => {
		const res = await fetch(lease.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease.token}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const text = await res.text();
		return JSON.parse(text.startsWith("{") ? text : (text.match(/^data: (.*)$/m)?.[1] ?? "{}")) as {
			result?: { tools?: { name: string }[] };
			error?: { message: string };
		};
	};
	return {
		lists: async () => (await rpc("tools/list", {})).result?.tools?.some((t) => t.name === "pl_attachments_list"),
		/** Whether a call reaches the tool, or the gateway's refusal of a name it does not serve. */
		calls: async () =>
			(await rpc("tools/call", { name: "pl_attachments_list", arguments: {} })).error?.message ?? "reached",
	};
}

beforeAll(async () => {
	const { previews } = await import("@prismalens/wire/config/previews");
	previews.contribute("a test", [
		{
			kind: "preview",
			id: ID,
			label: "Test only",
			sentence: "Try what no build lists.",
			turnedOff: { says: "What runs is stopped.", stopsWork: true },
			leaves: { tracks: "#1", when: "never" },
		},
	]);
	await gateAttentionRoutes(ID);
	TOOL.preview = ID;
	await pl.boot();
	await followPreview(pl, ID, {
		start: () => void work.push("start"),
		stop: () => void work.push("stop"),
	});
}, 120_000);

afterAll(async () => {
	delete TOOL.preview;
	await pl.dispose();
});

describe("a preview, from off to on and back", () => {
	it("starts off: listed, with its route and its tool hidden", async () => {
		expect(await listed()).toEqual([
			{
				id: ID,
				label: "Test only",
				sentence: "Try what no build lists.",
				on: false,
				problem: null,
				turnedOff: { says: "What runs is stopped.", stopsWork: true },
				issue: "https://github.com/prismalens/prismalens/issues/1",
			},
		]);
		expect(await answer("/attention/prefs")).toEqual(HIDDEN);
		const run = await agent("33333333-3333-4333-8333-333333333333");
		expect([await run.lists(), await run.calls()]).toEqual([false, UNKNOWN]);
	});

	it("works at once when turned on, and is gone from a run in progress when turned off", async () => {
		expect((await turn(true)).map((p) => [p.on, p.problem])).toEqual([[true, null]]);
		expect(work).toEqual(["stop", "start"]);
		expect(await answer("/attention/prefs")).toBe(200);
		const run = await agent("44444444-4444-4444-8444-444444444444");
		expect([await run.lists(), await run.calls()]).toEqual([true, "reached"]);

		expect((await turn(false)).map((p) => [p.on, p.problem])).toEqual([[false, null]]);
		expect(work).toEqual(["stop", "start", "stop"]);
		expect(await answer("/attention/prefs")).toEqual(HIDDEN);
		expect([await run.lists(), await run.calls()]).toEqual([false, UNKNOWN]);
	});

	it("is off, and says why, when its switch can't be read", async () => {
		await turn(true);
		await store("maybe");
		const logged = await captureErrorLog();
		expect((await listed()).map((p) => [p.on, p.problem])).toEqual([[false, "unreadable"]]);
		expect(await answer("/attention/prefs")).toEqual(HIDDEN);
		const line = ["Preview test-only is off: its switch can't be read", new Error("its stored value is not true or false")];
		expect(logged.mock.calls).toEqual([line, line]);
		logged.mockRestore();
		await store("true");
		expect(await answer("/attention/prefs")).toBe(200);
	});

	it("refuses a paired device that is not the owner, and leaves the switch as it was", async () => {
		await turn(false);
		const link = await pairingLink(pl, "phone", DEVICE_SCOPES);
		const device = await redeem(pl.url, link.token, "phone");
		const res = await fetch(`${pl.url}/api/previews/${ID}`, {
			method: "PUT",
			headers: { "content-type": "application/json", origin: pl.url, ...device },
			body: JSON.stringify({ on: true }),
		});
		expect([res.status, ((await res.json()) as { message: string }).message]).toEqual([
			403,
			"Only the owner can turn a preview on or off.",
		]);
		expect((await listed()).map((p) => p.on)).toEqual([false]);
	});

	it("answers 404 for a preview no build lists", async () => {
		const res = await pl.fetchAs("PUT", "/previews/gone", { on: true });
		expect([res.status, ((await res.json()) as { message: string }).message]).toEqual([404, "There is no such preview."]);
	});

	it("keeps the choice across a restart", async () => {
		await turn(true);
		await pl.stop();
		await pl.boot();
		expect((await listed()).map((p) => p.on)).toEqual([true]);
		expect(await answer("/attention/prefs")).toBe(200);
	});
});
