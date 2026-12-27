// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl upgrade --check` on the nightly channel against a real local server standing in for
// GitHub's release list: a slow link, and a refusal whose cause the command must name.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 15_000 }); // the slow case streams its body over 4 s

const h = vi.hoisted(() => ({
	workspace: "",
	log: {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		success: vi.fn(),
		start: vi.fn(),
	},
}));

vi.mock("consola", () => ({ default: h.log, consola: h.log }));
vi.mock("../version.js", () => ({
	cliVersion: () => "0.5.10-nightly.20261201.1",
}));
vi.mock("../host/config/index.js", async (original) => ({
	...(await original<typeof import("../host/config/index.js")>()),
	installChannel: () => "npm",
	updateOwner: () => "npm",
	installedService: () => null,
	getAppDataDir: () => h.workspace,
}));

import upgrade from "./upgrade.js";

const RELEASES = [
	{
		tag_name: "v0.5.11-nightly.20261208.3",
		draft: false,
		// What makes GitHub's list heavy: each release carries its assets and notes.
		body: "x".repeat(200_000),
		assets: [{ name: "SHA256SUMS" }],
	},
];

let server: Server;
let requested: string[];
const fetchPublic = globalThis.fetch;

function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
	server = createServer(handler);
	return new Promise((resolve) =>
		server.listen(0, "127.0.0.1", () =>
			resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
		),
	);
}

/** Sends GitHub's API requests to `origin`; a release's `SHA256SUMS` is attached. */
function routeGitHubTo(origin: string) {
	vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.origin === "https://github.com" && url.pathname.endsWith("/SHA256SUMS"))
			return new Response(null, { status: 302 });
		if (url.origin !== "https://api.github.com")
			throw new Error(`unexpected fetch ${url}`);
		requested.push(`${url.pathname}${url.search}`);
		return fetchPublic(`${origin}${url.pathname}${url.search}`, init);
	});
}

const check = () =>
	runCommand(upgrade, { rawArgs: ["--check", "--channel", "nightly"] });

beforeEach(() => {
	h.workspace = mkdtempSync(join(tmpdir(), "pl-check-net-"));
	requested = [];
	vi.clearAllMocks();
	vi.stubEnv("PRISMALENS_UPDATE_CHANNEL", "");
	vi.stubEnv("PRISMALENS_LAUNCHER", "/usr/local/bin/pl");
	vi.stubEnv("PRISMALENS_LAUNCHER_NODE", "/usr/local/bin/node");
	vi.stubEnv("PRISMALENS_LAUNCHER_VERSION", "0.5.10");
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`exit ${code}`);
	});
});
afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	server.closeAllConnections();
	await new Promise((r) => server.close(r));
	rmSync(h.workspace, { recursive: true, force: true });
});

describe("pl upgrade --check on the nightly channel", () => {
	it("finds the newest nightly over a link that takes 4 s to deliver a small release list", async () => {
		const body = JSON.stringify(RELEASES);
		routeGitHubTo(
			await serve((_req, res) => {
				res.writeHead(200, { "content-type": "application/json" });
				const half = Math.floor(body.length / 2);
				res.write(body.slice(0, half));
				setTimeout(() => res.end(body.slice(half)), 4_000);
			}),
		);

		await check();

		expect(h.log.error).not.toHaveBeenCalled();
		expect(h.log.info).toHaveBeenCalledWith(
			"0.5.11-nightly.20261208.3 is available on the nightly channel (you have 0.5.10-nightly.20261201.1, installed with npm). Upgrade with: pl upgrade",
		);
		expect(requested).toEqual(["/repos/prismalens/prismalens/releases?per_page=10"]);
	});

	it("says why GitHub's list could not be read: its status and the rate limit's reset", async () => {
		routeGitHubTo(
			await serve((_req, res) => {
				res.writeHead(403, {
					"x-ratelimit-remaining": "0",
					"x-ratelimit-reset": "1796900000",
				});
				res.end('{"message":"API rate limit exceeded"}');
			}),
		);

		await expect(check()).rejects.toThrow("exit 1");

		expect(h.log.error).toHaveBeenCalledWith(
			"Couldn't find the newest nightly release: GitHub answered HTTP 403, rate limit used up until 2026-12-10T10:53:20.000Z. Pass --version to pick one.",
		);
	});
});
