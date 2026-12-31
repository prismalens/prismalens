// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	OffOriginError,
	scrubSecrets,
	type SourceCredential,
	sourceRequestFn,
	TRUNCATED_HEADER,
} from "./source-request.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 90 ms; 3x, rounded up to the second, at least 5 s (#1154)

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];

async function fake(handler: Handler) {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((s) => new Promise((r) => s.close(r))),
	);
});

describe("sourceRequestFn: each credential kind reaches the upstream (#848)", () => {
	const cases: [SourceCredential, string, string | undefined][] = [
		[{ kind: "none" }, "authorization", undefined],
		[{ kind: "bearer", token: "tok-123" }, "authorization", "Bearer tok-123"],
		[
			{ kind: "header", name: "CF-Access-Client-Secret", value: "cf-789" },
			"cf-access-client-secret",
			"cf-789",
		],
	];
	for (const [credential, header, expected] of cases)
		it(`${credential.kind}`, async () => {
			let seen: string | undefined;
			let path = "";
			const base = await fake((req, res) => {
				seen = req.headers[header] as string | undefined;
				path = req.url ?? "";
				res.end("{}");
			});
			const res = await sourceRequestFn(`${base}/prom`, credential)(
				"GET",
				"/api/v1/query?query=up",
			);
			expect(res.status).toBe(200);
			expect(seen).toBe(expected);
			expect(path).toBe("/prom/api/v1/query?query=up");
		});
});

describe("sourceRequestFn: redirects", () => {
	it("follows a redirect on the same origin, with the credential", async () => {
		const auth: (string | undefined)[] = [];
		const base = await fake((req, res) => {
			auth.push(req.headers.authorization);
			if (req.url === "/old") {
				res.writeHead(302, { location: "/new" });
				return res.end();
			}
			res.end("here");
		});
		const res = await sourceRequestFn(base, { kind: "bearer", token: "t1" })(
			"GET",
			"/old",
		);
		expect(await res.text()).toBe("here");
		expect(auth).toEqual(["Bearer t1", "Bearer t1"]);
	});

	it("fails a redirect to another host and never sends it the credential", async () => {
		let otherHit = false;
		const other = await fake((_req, res) => {
			otherHit = true;
			res.end();
		});
		const base = await fake((_req, res) => {
			res.writeHead(307, { location: `${other}/steal` });
			res.end();
		});
		await expect(
			sourceRequestFn(base, { kind: "bearer", token: "t2" })("GET", "/"),
		).rejects.toBeInstanceOf(OffOriginError);
		expect(otherHit).toBe(false);
	});
});

describe("sourceRequestFn: limits", () => {
	it("stops reading past maxBytes and marks the response", async () => {
		const base = await fake((_req, res) => res.end("x".repeat(10_000)));
		const res = await sourceRequestFn(base, { kind: "none" }, {
			maxBytes: 1_000,
		})("GET", "/");
		expect(res.headers.get(TRUNCATED_HEADER)).toBe("1");
		expect((await res.text()).length).toBe(1_000);
	});
});

describe("sourceRequestFn: the first request stays on the origin (#848, OBJ-003)", () => {
	const counting = () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: string) => {
			calls.push(url);
			return new Response("{}");
		}) as unknown as typeof fetch;
		return { calls, fetchImpl };
	};

	for (const path of ["https://other.example/x", "//other.example/x", "HTTP://other.example/x"])
		it(`refuses ${path} before any fetch`, async () => {
			const { calls, fetchImpl } = counting();
			const fn = sourceRequestFn(
				"https://prom.example/prom",
				{ kind: "bearer", token: "t3" },
				{ fetchImpl },
			);
			await expect(fn("GET", path)).rejects.toBeInstanceOf(OffOriginError);
			expect(calls).toEqual([]);
		});
});

describe("scrubSecrets: longer secrets go first (#848)", () => {
	it("redacts token1234XYZ whole when token1234 is listed before it", () => {
		expect(scrubSecrets("a token1234XYZ b token1234", ["token1234", "token1234XYZ"])).toBe(
			"a [redacted] b [redacted]",
		);
	});
});
