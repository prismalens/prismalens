// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Only a person writes a project's scripts: not a paired device, not an agent's run token, not an agent tool. */
import { randomUUID } from "node:crypto";
import { createPairingLink, DEVICE_SCOPES, prismaPairingStore } from "../../src/host/auth/index.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp({ mcp: true });
let project = "";
let script = "";
let operator = "";
let lease: { url: string; token: string };

const made = { moments: ["worktree-made"] };
const commands = { posix: "planted", windows: "planted" };

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	project = (await pl.projectWithRepo("shop")).id;
	const { scripts } = await pl.api<{ scripts: { id: string }[] }>(`/repositories/${project}/scripts`, {
		method: "POST",
		body: { name: "install", command: "pnpm i", ...made },
	});
	script = scripts[0]?.id as string;
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "phone", scopes: DEVICE_SCOPES });
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "phone" }),
	});
	operator = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] as string;
	const thread = await pl.startChat("hold");
	const leased = await (await pl.gateway()).lease(thread, "prismalens-access", undefined, undefined, { subject: "none", attended: true });
	if (!leased) throw new Error("no gateway lease");
	lease = leased;
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

const writes = (): [name: string, method: string, path: string, body: unknown, refusal: string][] => {
	const scripts = `/repositories/${project}/scripts`;
	const settings = `/repositories/${project}/settings`;
	const owner = "Only the owner adds project scripts.";
	const own = "Only the owner can change a project's settings.";
	return [
		["add a script", "POST", scripts, { name: "planted", command: "planted", ...made }, owner],
		["change a script's command", "PATCH", `${scripts}/${script}`, { name: "install", command: "planted", ...made }, owner],
		["change a script's moment", "PATCH", `${scripts}/${script}`, { name: "install", command: "pnpm i", moments: ["worktree-removed"] }, owner],
		["remove a script", "DELETE", `${scripts}/${script}`, undefined, owner],
		["set Setup among the scripts", "PATCH", `${scripts}/setup`, { name: "Setup", command: "planted", ...made }, owner],
		["set the project's setup", "PATCH", settings, { revision: 0, set: { setup: commands } }, own],
		["set the project's teardown", "PATCH", settings, { revision: 0, set: { teardown: commands } }, own],
		["set a repository's setup", "PATCH", `/repositories/${project}/members/${randomUUID()}`, { revision: 0, set: { setup: commands } }, own],
	];
};

const stored = async () => {
	const row = await (await pl.prisma()).repository.findUniqueOrThrow({ where: { id: project } });
	return [row.metadata, row.overrides, row.settingsRevision];
};

async function send(headers: Record<string, string>, method: string, path: string, body: unknown) {
	const res = await fetch(`${pl.url}/api${path}`, {
		method,
		headers: { "content-type": "application/json", origin: pl.url, ...headers },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	return { status: res.status, message: (text.startsWith("{") ? (JSON.parse(text) as { message?: string }) : {}).message };
}

describe("writing a project's scripts", () => {
	it("is refused to a paired device that is not the owner, on every route, and nothing stored changes", async () => {
		const before = await stored();
		const got: unknown[] = [];
		for (const [name, method, path, body] of writes()) {
			const r = await send({ cookie: operator }, method, path, body);
			got.push([name, r.status, r.message]);
		}

		expect(got).toEqual(writes().map(([name, , , , refusal]) => [name, 403, refusal]));
		expect(await stored()).toEqual(before);
	});

	it("is refused to an agent's run token on every route, and nothing stored changes", async () => {
		const before = await stored();
		const got: unknown[] = [];
		for (const [name, method, path, body] of writes()) {
			const r = await send({ authorization: `Bearer ${lease.token}` }, method, path, body);
			got.push([name, r.status]);
		}

		expect(got).toEqual(writes().map(([name]) => [name, 401]));
		expect(await stored()).toEqual(before);
	});

	it("is offered by no tool an agent has", async () => {
		const res = await fetch(lease.url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"mcp-protocol-version": "2025-06-18",
				authorization: `Bearer ${lease.token}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});
		const text = await res.text();
		const data = text.startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) as string);
		const { tools } = (JSON.parse(data) as { result: { tools: { name: string; inputSchema: { properties?: object } }[] } }).result;

		expect(tools.map((t) => t.name)).toContain("pl_attachments_list");
		expect(
			tools.flatMap((t) =>
				[t.name, ...Object.keys(t.inputSchema.properties ?? {})]
					.filter((word) => /(?<!sub)script|setup|teardown|moments|repositor.*(set|update)/i.test(word))
					.map((word) => `${t.name}: ${word}`),
			),
		).toEqual([]);
	});
});
