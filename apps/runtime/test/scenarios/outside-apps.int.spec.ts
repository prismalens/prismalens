// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The whole app with outside apps off, as every build has it, and then on. */
import { afterAll, describe, expect, it, vi } from "vitest";
import { outsidePorts } from "../../src/transport/tool-clients/outside-ports.js";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 180_000 }); // boots the whole app and starts it again (#1154)

const pl = new ScenarioApp();

afterAll(async () => {
	await pl.dispose();
});

async function service() {
	const { OutsideAppsService } = await import("../../src/transport/tool-clients/outside-apps.service.js");
	const found = pl.resolve<InstanceType<typeof OutsideAppsService>>(OutsideAppsService);
	if (!found) throw new Error("the app provides no OutsideAppsService");
	return found;
}

/** The app's own answer, with the path taken out of the text so two paths can be compared. */
async function answered(method: "GET" | "POST", path: string) {
	const res = await fetch(`${pl.url}${path}`, {
		method,
		...(method === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {}),
		redirect: "manual",
	});
	const text = (await res.text()).replaceAll(path, "<path>").replace(/"timestamp":"[^"]*"/g, "");
	return { status: res.status, type: res.headers.get("content-type"), text };
}

describe("outside apps in the whole app", () => {
	it("is off by default, with no ports, setting, listener or sign-in routes; switched on, the same port answers at once, and after a restart", async () => {
		const { accepts, acceptsOn, freePair, hold, release, send } = await import(
			"../../src/transport/tool-clients/__fixtures__/outside-apps.js"
		);

		await pl.boot({ pauseDispatch: true });
		const { setting } = await pl.prisma();
		expect((await service()).state).toBe("off");
		expect(outsidePorts()).toEqual([]);
		expect(await setting.findUnique({ where: { key: "toolClients.ports" } })).toBeNull();

		const ports = await freePair();
		await setting.create({ data: { key: "toolClients.ports", value: JSON.stringify(ports), type: "json" } });
		await pl.stop();
		await pl.boot({ pauseDispatch: true });
		expect((await service()).state).toBe("off");
		expect(outsidePorts()).toEqual([]);
		expect([...(await acceptsOn(ports.local)), ...(await acceptsOn(ports.https))]).toEqual([false, false, false, false]);
		const paths = [
			["GET", "/connect/local/auth"],
			["POST", "/mcp"],
			["POST", "/register"],
			["POST", "/token"],
		] as const;
		const real: Awaited<ReturnType<typeof answered>>[] = [];
		const unknown: typeof real = [];
		for (const [method, path] of paths) {
			real.push(await answered(method, path));
			unknown.push(await answered(method, "/no-such-path"));
		}
		expect(real).toEqual(unknown);

		const turnOn = () => pl.fetchAs("PUT", "/previews/connected-apps", { on: true });
		const taken = await hold(ports.local);
		const refused = await turnOn();
		expect([refused.status, ((await refused.json()) as { message: string }).message]).toEqual([
			500,
			"Connected apps couldn't start, so it is off.",
		]);
		expect((await setting.findUnique({ where: { key: "preview.connected-apps" } }))?.value).toBe("false");
		await release(taken as NonNullable<typeof taken>);

		expect((await turnOn()).status).toBe(200);
		expect(await accepts(ports.local)).toBe(true);
		const live = await send(ports.local, "/.well-known/oauth-protected-resource");
		expect([live.status, live.json?.resource]).toEqual([200, `http://localhost:${ports.local}/mcp`]);
		await pl.stop();
		expect(await accepts(ports.local)).toBe(false);
		await pl.boot({ pauseDispatch: true });
		expect((await service()).state).toBe("open");
		expect(outsidePorts()).toEqual([ports.local, ports.https]);
		expect(await accepts(ports.local)).toBe(true);
		const found = await send(ports.local, "/.well-known/oauth-protected-resource");
		expect([found.status, found.json?.resource]).toEqual([200, `http://localhost:${ports.local}/mcp`]);
		await pl.stop();
		expect(await accepts(ports.local)).toBe(false);
	}, 180_000);
});
