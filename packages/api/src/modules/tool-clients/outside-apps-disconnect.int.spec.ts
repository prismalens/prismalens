// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a connected app may still do after Disconnect or lower limits, mid-call and between calls. */
import { resultValue } from "@prismalens/integrations/harness";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type AddedCall,
	addTool,
	allowOwn,
	api,
	app,
	ask,
	bootOwnerApp,
	clean,
	closeOwnerApp,
	codeOfRequest,
	connected,
	continueTo,
	deferred,
	disconnect,
	exchangeCode,
	here,
	list,
	owner,
	toolCall,
	view,
} from "./__fixtures__/owner.js";
import { LIMITS, mcp, prisma } from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 30_000 });

beforeAll(bootOwnerApp, 60_000);
afterAll(closeOwnerApp);
beforeEach(clean);

const OLD = { scope: "view", level: "supervised", projects: [] as string[] } as const;
const WORDS = "the-tool-answer-words";

/** A tool that holds until told; `held` resolves with what it was given. */
function holding(action: "read" | "send") {
	const held = deferred<AddedCall>();
	const value = deferred<object>();
	addTool("hold", action, (call) => {
		held.give(call);
		return value.promise;
	});
	return { held: held.promise, give: value.give };
}

/** What the app reads as the tool's answer. */
const valueOf = (reply: Awaited<ReturnType<typeof toolCall>>) =>
	resultValue(reply.json.result.content[0].text);

const reason = (p: Promise<void>) =>
	p.then(
		() => "allowed",
		(e: { code?: string }) => e.code,
	);

describe("Disconnect", () => {
	it("refuses the old token and asks the same browser again, offering the old limits on the same row", async () => {
		const a = await connected(here, { limits: { ...OLD } });
		expect((await disconnect(a.rowId)).status).toBe(200);
		expect((await mcp(here, a.access)).status).toBe(401);

		const again = await ask(here, { clientId: a.clientId, browser: a.browser });
		const page = await view(here, again.id, again.browser, owner);
		expect(page.view === "answer" && [page.request.clientId, page.request.limits]).toEqual([a.rowId, OLD]);
		expect(await continueTo(again).catch((e: Error) => e.message)).toBe("the page shows answer");

		await allowOwn(again, { ...OLD });
		const token = await exchangeCode(again, await codeOfRequest(again));
		expect(token.status).toBe(200);
		expect((await list()).clients.map((c) => [c.id, c.state, c.limits])).toEqual([[a.rowId, "connected", OLD]]);
		expect([(await mcp(here, a.access)).status, (await mcp(here, token.json.access_token)).status]).toEqual([
			401, 200,
		]);
	});

	it("ends two allowed requests of the app that were not collected: neither code buys a token", async () => {
		const a = await connected(here);
		const one = await ask(here, { clientId: a.clientId });
		const two = await ask(here, { clientId: a.clientId });
		await allowOwn(one);
		await allowOwn(two);
		const codes = [await codeOfRequest(one), await codeOfRequest(two)];
		expect((await disconnect(a.rowId)).status).toBe(200);
		const tries = [await exchangeCode(one, codes[0] as string), await exchangeCode(two, codes[1] as string)];
		expect(tries.map((t) => [t.status, t.json?.error])).toEqual([
			[400, "invalid_grant"],
			[400, "invalid_grant"],
		]);
		expect((await prisma.toolClient.findMany({})).map((c) => c.offReason)).toEqual(["disconnected"]);
	});

	it("ends an allowed request the browser never followed, so it gives no code", async () => {
		const a = await connected(here);
		const one = await ask(here, { clientId: a.clientId });
		await allowOwn(one);
		const next = await continueTo(one);
		await disconnect(a.rowId);
		const reply = await one.browser.get(here, next);
		expect(new URL(reply.headers.location ?? "http://none").searchParams.has("code")).toBe(false);
		expect(await view(here, one.id, one.browser, owner)).toEqual({ view: "ended" });
	});

	it("answers 401 to a call whose tool is still held, aborts it, and check() then throws off", async () => {
		const a = await connected(here);
		const tool = holding("read");
		const reply = toolCall(here, a.access, "hold");
		const call = await tool.held;
		expect(call.signal.aborted).toBe(false);
		await disconnect(a.rowId);
		const answered = await reply;
		expect([answered.status, answered.text.includes(WORDS)]).toEqual([401, false]);
		expect(call.signal.aborted).toBe(true);
		expect(await reason(call.check(null))).toBe("off");
		tool.give({ words: WORDS });
	});

	it("answers 401 and none of the tool's words when the tool returns in the tick the sign-in ends", async () => {
		const a = await connected(here);
		const tool = holding("read");
		const reply = toolCall(here, a.access, "hold");
		const call = await tool.held;
		let armed = true;
		app.clients.onEnded(() => {
			if (armed) tool.give({ words: WORDS });
			armed = false;
		});
		await disconnect(a.rowId);
		const answered = await reply;
		expect(armed).toBe(false);
		expect([answered.status, answered.text.includes(WORDS)]).toEqual([401, false]);
		expect(call.signal.aborted).toBe(true);
		expect(await reason(call.check(null))).toBe("off");
	});
});

describe("calls open at once", () => {
	it("are 20 for one sign-in: one more is 429 while another app is served, and a place is free again when one ends", async () => {
		const a = await connected(here);
		const other = await connected(here, { name: "Other" });
		const gives: (() => void)[] = [];
		let hold = true;
		addTool("many", "read", async () => {
			if (hold) await new Promise<void>((done) => gives.push(done));
			return {};
		});
		const open = Array.from({ length: 20 }, () => toolCall(here, a.access, "many"));
		await vi.waitFor(() => expect(gives).toHaveLength(20), { timeout: 10_000 });
		hold = false;
		const over = await toolCall(here, a.access, "many");
		expect([over.status, over.json.error]).toEqual([429, "slow_down"]);
		expect((await toolCall(here, other.access, "many")).status).toBe(200);
		gives[0]?.();
		await Promise.race(open);
		expect((await toolCall(here, a.access, "many")).status).toBe(200);
		for (const give of gives) give();
		expect((await Promise.all(open)).map((r) => r.status)).toEqual(Array(20).fill(200));
	});
});

describe("limits", () => {
	it("hold for the next check() of a tool that is running when they are lowered to view", async () => {
		const a = await connected(here);
		const tool = holding("send");
		const reply = toolCall(here, a.access, "hold");
		const call = await tool.held;
		const target = { projectId: null, level: "supervised" } as const;
		expect(await reason(call.check(target))).toBe("allowed");
		const patched = await api("PATCH", `/tool-clients/apps/${a.rowId}`, {
			limits: { ...LIMITS, scope: "view" },
		});
		expect(patched.status).toBe(200);
		expect(await reason(call.check(target))).toBe("view_only");
		tool.give({});
		expect((await reply).status).toBe(200);
	});

	it("refuse a start tool at once for a view app, and it never runs", async () => {
		const a = await connected(here, { limits: { ...LIMITS, scope: "view" } });
		let ran = 0;
		addTool("begin", "start", async ({ check }) => {
			const refused = await reason(check(null));
			if (refused === "allowed") ran++;
			return { refused };
		});
		const reply = await toolCall(here, a.access, "begin");
		expect(valueOf(reply)).toEqual({ refused: "view_only" });
		expect(ran).toBe(0);
	});

	it.each(["start", "send"] as const)(
		"run a %s tool for a supervised work app, whose check() passes supervised and refuses full-access",
		async (action) => {
			const a = await connected(here, {
				limits: { scope: "work", level: "supervised", projects: null },
			});
			let checks: unknown[] = [];
			addTool("act", action, async (call) => {
				checks = [
					await reason(call.check({ projectId: null, level: "supervised" })),
					await reason(call.check({ projectId: null, level: "full-access" })),
				];
				return { done: true };
			});
			const reply = await toolCall(here, a.access, "act");
			expect(valueOf(reply)).toEqual({ done: true });
			expect(checks).toEqual(["allowed", "above_level"]);
		},
	);
});
