// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RequestListener } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptsOn, cleanUp, freePair, hold, HOSTS, send } from "./__fixtures__/outside-apps.js";
import { type LoopbackListener, listenOnLoopback } from "./loopback-listener.js";

vi.setConfig({ testTimeout: 15_000 }); // real sockets; far over the slowest test alone (#1154)

const opened: LoopbackListener[] = [];

afterEach(async () => {
	for (const one of opened.splice(0)) await one.close();
	await cleanUp();
});

const handler: RequestListener = (req, res) => {
	res.end(`heard ${req.url}`);
};

const listen = async (port: number) => {
	const made = await listenOnLoopback(port, handler);
	if (made) opened.push(made);
	return made;
};

describe("listenOnLoopback", () => {
	it("serves the handler on both loopback addresses and frees the port on close", async () => {
		const { local: port } = await freePair();
		const made = await listen(port);
		expect(made?.port).toBe(port);
		const heard = await Promise.all(HOSTS.map(async (host) => (await send(port, "/x", { host })).text));
		expect(heard).toEqual(["heard /x", "heard /x"]);
		await made?.close();
		expect(await acceptsOn(port)).toEqual([false, false]);
	});

	it.each([
		["127.0.0.1", [true, false]],
		["::1", [false, true]],
	] as const)("gives null and opens neither when the port is held on %s", async (host, left) => {
		const { local: port } = await freePair();
		await hold(port, host);
		expect(await listen(port)).toBeNull();
		expect(await acceptsOn(port)).toEqual(left);
	});
});
