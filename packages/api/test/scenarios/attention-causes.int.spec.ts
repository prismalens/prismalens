// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AttentionEvents } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });
const pl = new ScenarioApp();

type Notice = {
	channel: string;
	interrupt: boolean;
	sound: boolean;
	threadId: string | null;
	eventId: string;
	count: number;
	kind: string;
};
type Delivered = { notice: Notice | null; active: string[]; body: string };

const quiet = (active: string[]): Delivered => ({ notice: null, active, body: "" });

async function setPrefs(threads: "off" | "always") {
	const body = {
		mode: "both",
		groups: { threads, pullRequests: "background", projects: "background", app: "always" },
		events: { needsYou: true, finished: true, failed: true },
		when: "unfocused",
	};
	expect(await pl.api("/attention/prefs", { method: "PUT", body })).toEqual(body);
}

async function ask() {
	const { investigationId: threadId } = await pl.api<{investigationId: string}>("/threads", {
		method: "POST", body: { subject: {kind:"none"}, text: "Check the checkout fake-session:ask", accessLevel: "supervised" },
	});
	const event = await eventually(async () => {
		const {events} = await pl.api<AttentionEvents>("/attention/events?filter=unread&limit=200");
		return events.find((e) => e.threadId === threadId && e.kind === "needs_you");
	}, (e) => !!e, "a supervised permission request", 45_000);
	if (!event) throw new Error("missing permission request");
	return event;
}

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

it("a focused tab stays quiet by default, Always delivers only there and Off clears active notices", async () => {
	const tab = { id: "tab-a", shell: false, focused: true, viewing: null };
	const shell = { id: "shell-1", shell: true, focused: false, viewing: null };
	const deliver = (client: typeof tab) => pl.api<Delivered>("/attention/delivery", { method: "POST", body: client });
	expect([await deliver(tab), await deliver(shell)]).toEqual([quiet([]), quiet([])]);
	const first = await ask();
	try {
		expect([await deliver(shell), await deliver(tab)]).toEqual([quiet([first.id]), quiet([first.id])]);
		await setPrefs("always");
		const second = await ask();
		try {
			const active = [first.id, second.id];
			const notice = { channel: "app", interrupt: true, sound: false, threadId: second.threadId, eventId: second.id, count: 1, kind: "needs_you" };
			expect([await deliver(shell), await deliver(tab)]).toEqual([quiet(active), { notice, active, body: "A thread needs your answer." }]);
			expect(await pl.api("/attention/read", { method: "POST", body: {ids:[second.id]} })).toEqual({marked:1});
			expect(await deliver(tab)).toEqual(quiet([first.id]));
			await setPrefs("off");
			expect([await deliver(shell), await deliver(tab)]).toEqual([quiet([]), quiet([])]);
		} finally {
			await pl.api(threadPath(second.threadId) + "/cancel", {method:"POST"});
		}
	} finally {
		await pl.api(threadPath(first.threadId) + "/cancel", {method:"POST"});
	}
});
