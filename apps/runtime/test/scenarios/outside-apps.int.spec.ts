// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The whole app with outside apps off, as every build has it, and then on. */
import { afterAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import {
	findSettingRow,
	listeningOutsidePorts,
	outsideAppsFixtures,
	outsideAppsService,
	seedSetting,
} from "./support/helpers-projects.js";

vi.setConfig({ testTimeout: 180_000 }); // boots the whole app and starts it again (#1154)

const pl = new ScenarioApp();

afterAll(async () => {
	await pl.dispose();
});

const service = () => outsideAppsService(pl);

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
		const { accepts, acceptsOn, freePair, hold, release, send } = await outsideAppsFixtures();

		await pl.boot({ pauseDispatch: true });
		expect((await service()).state).toBe("off");
		expect(await listeningOutsidePorts()).toEqual([]);
		expect(await findSettingRow(pl, "toolClients.ports")).toBeNull();

		const ports = await freePair();
		await seedSetting(pl, { key: "toolClients.ports", value: JSON.stringify(ports), type: "json" });
		await pl.stop();
		await pl.boot({ pauseDispatch: true });
		expect((await service()).state).toBe("off");
		expect(await listeningOutsidePorts()).toEqual([]);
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
		expect((await findSettingRow(pl, "preview.connected-apps"))?.value).toBe("false");
		await release(taken as NonNullable<typeof taken>);

		expect((await turnOn()).status).toBe(200);
		expect(await accepts(ports.local)).toBe(true);
		const live = await send(ports.local, "/.well-known/oauth-protected-resource");
		expect([live.status, live.json?.resource]).toEqual([200, `http://localhost:${ports.local}/mcp`]);
		await pl.stop();
		expect(await accepts(ports.local)).toBe(false);
		await pl.boot({ pauseDispatch: true });
		expect((await service()).state).toBe("open");
		expect(await listeningOutsidePorts()).toEqual([ports.local, ports.https]);
		expect(await accepts(ports.local)).toBe(true);
		const found = await send(ports.local, "/.well-known/oauth-protected-resource");
		expect([found.status, found.json?.resource]).toEqual([200, `http://localhost:${ports.local}/mcp`]);
		await pl.stop();
		expect(await accepts(ports.local)).toBe(false);
	}, 180_000);
});
