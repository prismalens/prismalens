// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { AGENT_REGISTRY } from "./agents.js";

const OFFERED = [
	{ id: "gemma4:31b-cloud", name: "gemma4:31b-cloud" },
	{ id: "gpt-6.2-sol", name: "6.2 Sol" },
	{ id: "gpt-6.2-astra", name: "6.2 Astra" },
];
const served = (offered: typeof OFFERED, env: Record<string, string>, current: string | null) =>
	AGENT_REGISTRY.codex.servedModels?.(offered, {
		env,
		current,
		readConfig: (file) => readFile(join(env.CODEX_HOME ?? "", file), "utf8").catch(() => null),
	});

describe("Codex with a custom model_provider lists that provider's models", () => {
	let home: string;
	let server: Server | undefined;
	let seen: { url?: string; headers?: IncomingHttpHeaders } = {};
	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "codex-home-"));
		seen = {};
	});
	afterEach(async () => {
		rmSync(home, { recursive: true, force: true });
		await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
		server = undefined;
	});

	async function serve(body: unknown, status = 200): Promise<string> {
		server = createServer((req, res) => {
			seen = { url: req.url, headers: req.headers };
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(body));
		});
		await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
		return `http://127.0.0.1:${(server?.address() as AddressInfo).port}/v1`;
	}

	const config = (toml: string) => writeFileSync(join(home, "config.toml"), toml);

	it("keeps only the models the provider serves, plus the configured one, and sends its env_key as a bearer", async () => {
		const base = await serve({ data: [{ id: "gpt-6.2-sol" }, { id: "qwen3:8b" }] });
		config(
			`model = "gemma4:31b-cloud"\nmodel_provider = "mylab"\n[model_providers.mylab]\nname = "Lab"\nbase_url = "${base}"\nenv_key = "LAB_KEY"\n`,
		);
		const out = await served(OFFERED, { CODEX_HOME: home, LAB_KEY: "k1" }, "gemma4:31b-cloud");
		expect(out).toEqual({
			models: [
				{ id: "gemma4:31b-cloud", name: "gemma4:31b-cloud" },
				{ id: "gpt-6.2-sol", name: "6.2 Sol" },
				{ id: "qwen3:8b", name: "qwen3:8b" },
			],
		});
		expect(seen.url).toBe("/v1/models");
		expect(seen.headers?.authorization).toBe("Bearer k1");
	});

	it("reads model_provider from the active profile", async () => {
		const base = await serve({ data: [{ id: "gpt-6.2-astra" }] });
		config(
			`profile = "lab"\n[profiles.lab]\nmodel_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\n`,
		);
		const out = await served(OFFERED, { CODEX_HOME: home }, null);
		expect(out).toEqual({ models: [{ id: "gpt-6.2-astra", name: "6.2 Astra" }] });
	});

	it("keeps the agent's list and says the endpoint did not answer", async () => {
		const base = await serve({ error: "nope" }, 503);
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\n`);
		const out = await served(OFFERED, { CODEX_HOME: home }, "gemma4:31b-cloud");
		expect(out).toEqual({
			models: OFFERED,
			note: `Codex's model provider mylab did not answer ${base}/models (HTTP 503), so these models may not be served there.`,
		});
	});

	it("sends no provider header to another origin a redirect points at, and says it redirected", async () => {
		let leaked: IncomingHttpHeaders | undefined;
		const other = createServer((req, res) => {
			leaked = req.headers;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: "gpt-6.2-sol" }] }));
		});
		await new Promise<void>((ready) => other.listen(0, "127.0.0.1", ready));
		const target = `http://localhost:${(other.address() as AddressInfo).port}/v1/models`;
		server = createServer((_req, res) => res.writeHead(302, { location: target }).end());
		await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
		const base = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/v1`;
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\nhttp_headers = { "x-team-key" = "secret-h" }\n`);
		const out = await served(OFFERED, { CODEX_HOME: home }, null);
		await new Promise<void>((done) => other.close(() => done()));
		expect(leaked).toBeUndefined();
		expect(out?.note).toBe(`Codex's model provider mylab did not answer ${base}/models (HTTP 302), so these models may not be served there.`);
	});

	it("follows a same-origin redirect to the model list, keeping the provider header", async () => {
		const hits: { url?: string; key?: string | string[] }[] = [];
		server = createServer((req, res) => {
			hits.push({ url: req.url, key: req.headers["x-team-key"] });
			if (req.url === "/v1/models") return res.writeHead(302, { location: "/v2/models" }).end();
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: "gpt-6.2-sol" }] }));
		});
		await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
		const base = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/v1`;
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\nhttp_headers = { "x-team-key" = "secret-h" }\n`);
		const out = await served(OFFERED, { CODEX_HOME: home }, null);
		expect(hits).toEqual([
			{ url: "/v1/models", key: "secret-h" },
			{ url: "/v2/models", key: "secret-h" },
		]);
		expect(out).toEqual({ models: [{ id: "gpt-6.2-sol", name: "6.2 Sol" }] });
	});

	it("resolves each relative redirect against the hop before it", async () => {
		const hits: string[] = [];
		server = createServer((req, res) => {
			hits.push(req.url ?? "");
			if (req.url === "/v1/models") return res.writeHead(302, { location: "/v2/start" }).end();
			if (req.url === "/v2/start") return res.writeHead(302, { location: "models" }).end();
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: "gpt-6.2-astra" }] }));
		});
		await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
		const base = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/v1`;
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\n`);
		const out = await served(OFFERED, { CODEX_HOME: home }, null);
		expect(hits).toEqual(["/v1/models", "/v2/start", "/v2/models"]);
		expect(out).toEqual({ models: [{ id: "gpt-6.2-astra", name: "6.2 Astra" }] });
	});

	it("names the timeout when the endpoint stalls after its headers", async () => {
		server = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.write('{"data": [');
		});
		await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
		const base = `http://127.0.0.1:${(server?.address() as AddressInfo).port}/v1`;
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "${base}"\n`);
		const out = await AGENT_REGISTRY.codex.servedModels?.(
			OFFERED,
			{ env: { CODEX_HOME: home }, current: null, readConfig: (file) => readFile(join(home, file), "utf8") },
		);
		expect(out?.note).toBe(`Codex's model provider mylab did not answer ${base}/models in 3s, so these models may not be served there.`);
		server.closeAllConnections();
	}, 10_000);

	it("keeps credentials and query values out of the note", async () => {
		config(`model_provider = "mylab"\n[model_providers.mylab]\nbase_url = "http://user:pw@127.0.0.1:9/v1?api_key=tok"\n`);
		const out = await served(OFFERED, { CODEX_HOME: home }, null);
		expect(out?.note).toBe("Codex's model provider mylab did not answer http://127.0.0.1:9/v1/models (no connection), so these models may not be served there.");
	});

	it("changes nothing for the default OpenAI provider or with no config", async () => {
		expect(await served(OFFERED, { CODEX_HOME: home }, null)).toBeNull();
		config(`model_provider = "openai"\n`);
		expect(await served(OFFERED, { CODEX_HOME: home }, null)).toBeNull();
	});
});
