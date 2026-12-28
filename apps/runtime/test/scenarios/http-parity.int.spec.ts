// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a client gets over the wire from the built entry point, as a process of its own: the
 * middleware, static files, event streams, terminal socket and stop that the scenario harness
 * leaves out. The package's `test` script builds `dist`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { installFakeAgent, releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { createPairingLink, DEVICE_SCOPES, OPERATOR_SCOPES, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { LAUNCHER_STOP_MESSAGE } from "../../src/host/config/index.js";
import { prisma } from "../../src/store/index.js";

vi.setConfig({ testTimeout: 30_000 });

const PAGE = "<!doctype html><title>parity</title>";
const SCRIPT = "export {};\n";
const home = process.env.PRISMALENS_HOME as string;
const site = mkdtempSync(join(tmpdir(), "pl-parity-site-"));

let child: ChildProcess;
let exited: Promise<NodeJS.Signals | number | null>;
let port = 0;
let base = "";

interface Device {
	id: string;
	cookie: string;
	terminalKey?: string;
}
let owner: Device;
let operator: Device;
let viewer: Device;

async function freePort(): Promise<number> {
	for (;;) {
		const server = createServer();
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const { port: found } = server.address() as { port: number };
		await new Promise<void>((done) => server.close(() => done()));
		if (found < 3000 || found >= 3100) return found;
	}
}

async function pair(scopes: readonly string[], headers: Record<string, string> = {}): Promise<Device> {
	const link = await createPairingLink(prismaPairingStore(prisma), { label: "parity", scopes });
	const res = await fetch(`${base}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: base, ...headers },
		body: JSON.stringify({ token: link.token, name: "parity" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	const body = (await res.json()) as { device: { id: string }; terminalKey?: string };
	return { id: body.device.id, cookie: cookie.split(";")[0] as string, terminalKey: body.terminalKey };
}

beforeAll(async () => {
	mkdirSync(join(site, "assets"));
	writeFileSync(join(site, "index.html"), PAGE);
	writeFileSync(join(site, "assets", "app-abc123.js"), SCRIPT);
	mkdirSync(join(site, "bin"));
	installFakeAgent(join(site, "bin"), { session: "queue-held", stateDir: join(site, "agent-state") });
	// The host's shell, without the clock job's libfaketime: under it a login file's `locale` never returns.
	const shellFile = join(site, "shell");
	writeFileSync(shellFile, `#!/bin/sh\nunset LD_PRELOAD\nexec "${process.env.SHELL || "/bin/sh"}" "$@"\n`, { mode: 0o755 });
	port = await freePort();
	base = `http://127.0.0.1:${port}`;
	child = spawn(process.execPath, [resolve("dist/src/bootstrap/main.js")], {
		env: {
			...process.env,
			PATH: `${join(site, "bin")}${delimiter}${process.env.PATH ?? ""}`,
			SHELL: shellFile,
			NODE_ENV: "production",
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_STATIC_DIR: site,
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			PRISMALENS_LOG_CONSOLE: "quiet",
		},
		stdio: ["ignore", "ignore", "inherit", "ipc"],
		windowsHide: true,
	});
	exited = new Promise((done) => child.once("exit", (code, signal) => done(signal ?? code)));
	await vi.waitFor(async () => {
		const { status } = await fetch(`${base}/health/ready`);
		if (status !== 200) throw new Error(`not ready: ${status}`);
	}, {
		timeout: 90_000,
		interval: 200,
	});
	owner = await pair(OPERATOR_SCOPES);
	operator = await pair(DEVICE_SCOPES);
	viewer = await pair([READ_SCOPE]);
}, 120_000);

afterAll(async () => {
	if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	await exited;
	await prisma.$disconnect();
	rmSync(site, { recursive: true, force: true, maxRetries: 10 });
});

interface Ask {
	method?: string;
	body?: string | FormData;
	as?: Device | null;
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

const send = (path: string, ask: Ask = {}) => {
	const as = ask.as === undefined ? owner : ask.as;
	return fetch(`${base}${path}`, {
		method: ask.method ?? "GET",
		headers: {
			origin: base,
			...(typeof ask.body === "string" ? { "content-type": "application/json" } : {}),
			...(as ? { cookie: as.cookie } : {}),
			...ask.headers,
		},
		...(ask.body === undefined ? {} : { body: ask.body }),
		...(ask.signal ? { signal: ask.signal } : {}),
	});
};

const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

/** The `data:` payloads of an event stream, read until `until` holds; the stream is left after. */
async function dataUntil(path: string, until: (all: unknown[]) => boolean) {
	const gone = new AbortController();
	const res = await send(path, { signal: gone.signal });
	const reader = (res.body as ReadableStream<Uint8Array>).getReader();
	const text = new TextDecoder();
	const all: unknown[] = [];
	let rest = "";
	while (!until(all)) {
		const { value, done } = await reader.read();
		if (done) break;
		const frames = (rest + text.decode(value, { stream: true })).split("\n\n");
		rest = frames.pop() as string;
		for (const frame of frames) {
			const data = /^data: (.*)$/m.exec(frame)?.[1];
			if (data) all.push(JSON.parse(data));
		}
	}
	gone.abort();
	return { res, all };
}

const CURSOR = /^[0-9a-f]{8}\.\d+$/;

type Frame = { beat?: true; reset?: true; cursor: string; topics?: string[] };
const previewsFrame = (all: unknown[]) => (all as Frame[]).some((f) => f.topics?.includes("previews"));

describe("event streams", () => {
	it("Given the change stream, When it opens, Then it is an unbuffered, uncompressed event stream that beats its cursor first", async () => {
		const after = (await send("/api/threads/feed")).headers.get("x-pl-live-cursor") as string;
		expect(after).toMatch(CURSOR);

		const { res, all } = await dataUntil(`/api/live/changes?after=${after}`, (a) => a.length > 0);

		expect(res.status).toBe(200);
		expect({
			type: res.headers.get("content-type"),
			cache: res.headers.get("cache-control"),
			encoding: res.headers.get("content-encoding"),
			connection: res.headers.get("connection"),
		}).toEqual({ type: "text/event-stream", cache: null, encoding: null, connection: "keep-alive" });
		expect(res.headers.get("x-pl-live-cursor")).toMatch(CURSOR);
		expect(all[0]).toEqual({ beat: true, cursor: after });
	});

	it("Given a client that left the change stream, When it reconnects with its cursor, Then what changed since is replayed", async () => {
		const after = (await send("/api/threads/feed")).headers.get("x-pl-live-cursor") as string;
		const set = await send("/api/previews/message-queue", { method: "PUT", body: '{"on":true}' });
		expect(set.status).toBe(200);

		const first = await dataUntil(`/api/live/changes?after=${after}`, previewsFrame);
		const again = await dataUntil(`/api/live/changes?after=${after}`, previewsFrame);

		expect(previewsFrame(first.all)).toBe(true);
		expect(previewsFrame(again.all)).toBe(true);
		expect((await send("/health/live", { as: null })).status).toBe(200);
	});

	it("Given a cursor this process never gave, When the change stream opens with it, Then it says to re-read everything", async () => {
		const { all } = await dataUntil("/api/live/changes?after=00000000.0", (a) =>
			(a as Frame[]).some((f) => f.reset),
		);

		const reset = (all as Frame[]).find((f) => f.reset);
		expect(reset?.cursor).toMatch(CURSOR);
		expect(Object.keys(reset ?? {}).sort()).toEqual(["cursor", "reset"]);
	});

	it("Given a thread this process holds no stream for, When its stream is opened, Then it ends empty with the stream's headers", async () => {
		const res = await send(`/api/threads/${randomUUID()}/stream`, {
			headers: { "accept-encoding": "gzip" },
		});

		expect({
			status: res.status,
			type: res.headers.get("content-type"),
			cache: res.headers.get("cache-control"),
			connection: res.headers.get("connection"),
			buffering: res.headers.get("x-accel-buffering"),
			encoding: res.headers.get("content-encoding"),
			short: res.headers.get("x-ratelimit-limit-short"),
			medium: res.headers.get("x-ratelimit-limit-medium"),
			body: await res.text(),
		}).toEqual({
			status: 200,
			type: "text/event-stream",
			cache: "no-cache, no-transform",
			connection: "keep-alive",
			buffering: "no",
			encoding: null,
			short: "10",
			medium: "60",
			body: "",
		});
	});
});

const form = (bytes: string | Uint8Array<ArrayBuffer>, name: string, type: string) => {
	const body = new FormData();
	body.append("file", new File([bytes], name, { type }));
	return body;
};
const uploadPath = () => `/api/threads/drafts/${randomUUID()}/attachments`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const stored = (name: string, text: string) => ({
	id: expect.stringMatching(/^[0-9a-f-]{36}$/),
	name,
	mimeType: "text/plain",
	size: text.length,
	sha256: sha(text),
	createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
});

describe("uploads", () => {
	it("Given a text file, When it is attached, Then it is stored under the type its bytes have", async () => {
		const res = await send(uploadPath(), { method: "POST", body: form("hello", "note.txt", "text/plain") });

		expect(await answer(res)).toEqual({ status: 200, body: stored("note.txt", "hello") });
	});

	it("Given a file over 25 MB, When it is attached, Then it is refused as too large", async () => {
		const big = new Uint8Array(25 * 1024 * 1024 + 1);
		const res = await send(uploadPath(), { method: "POST", body: form(big, "big.bin", "application/octet-stream") });

		expect(await answer(res)).toEqual({
			status: 413,
			body: { defined: false, code: "PAYLOAD_TOO_LARGE", status: 413, message: "Files up to 25 MB" },
		});
	});

	it("Given a file named as a picture that is text, When it is attached, Then it is taken as text", async () => {
		const res = await send(uploadPath(), { method: "POST", body: form("hello", "shot.png", "image/png") });

		expect(await answer(res)).toEqual({ status: 200, body: stored("shot.png", "hello") });
	});

	it("Given a body type a cross-site form can send, When it is posted, Then it is refused as unsupported", async () => {
		const res = await send(uploadPath(), {
			method: "POST",
			body: "hello",
			headers: { "content-type": "text/plain;charset=UTF-8" },
		});

		expect(await answer(res)).toEqual({
			status: 415,
			body: {
				statusCode: 415,
				error: "Unsupported Media Type",
				message: "PrismaLens accepts JSON request bodies, not text/plain.",
			},
		});
	});
});

/** The status the terminal socket's upgrade gets: 101 once open. */
function upgrade(
	query: string,
	origin: string,
	cookie: string,
	headers: Record<string, string> = {},
): Promise<number | undefined> {
	return new Promise((done, fail) => {
		const socket = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/socket${query}`, {
			origin,
			headers: { cookie, ...headers },
		});
		socket.once("open", () => {
			socket.close();
			done(101);
		});
		socket.once("unexpected-response", (req, res) => {
			done(res.statusCode);
			req.destroy();
		});
		socket.once("error", fail);
	});
}

async function ticket(): Promise<string> {
	const res = await send("/api/terminal/ticket", {
		method: "POST",
		body: JSON.stringify({ key: owner.terminalKey }),
	});
	return ((await res.json()) as { ticket: string }).ticket;
}

describe("the terminal's socket", () => {
	it("Given no terminal key, When a ticket is asked for, Then it is refused, and the socket opens for no one without one", async () => {
		const res = await send("/api/terminal/ticket", { method: "POST", body: '{"key":"wrong"}' });

		expect(await answer(res)).toEqual({
			status: 403,
			body: {
				defined: false,
				code: "FORBIDDEN",
				status: 403,
				message: "The terminal opens only on the host.",
				data: { reason: "no-key" },
			},
		});
		expect(await upgrade("", base, owner.cookie)).toBe(403);
	});

	it("Given a ticket, When another origin uses it, Then the upgrade is refused, and the host's own page opens it", async () => {
		expect(await upgrade(`?ticket=${await ticket()}`, "http://evil.example", owner.cookie)).toBe(403);
		expect(await upgrade(`?ticket=${await ticket()}`, base, owner.cookie)).toBe(101);
	});
});

const refused = (message: string) => ({
	status: 403,
	body: { defined: false, code: "FORBIDDEN", status: 403, message },
});

describe("who may call", () => {
	it("Given a paired device, When it sends its token as a Bearer, Then it is signed in", async () => {
		const token = decodeURIComponent(operator.cookie.slice(operator.cookie.indexOf("=") + 1));
		const res = await send("/api/threads/feed", { as: null, headers: { authorization: `Bearer ${token}` } });

		expect(res.status).toBe(200);
	});

	it("Given a device with no right to view, When it reads, Then it is refused", async () => {
		const blind = await pair([]);

		expect(await answer(await send("/api/threads/feed", { as: blind }))).toEqual(
			refused("This device can't view runs."),
		);
	});

	it("Given a device that may only view, When it starts a thread, Then it is refused", async () => {
		const res = await send("/api/threads", { method: "POST", body: "{}", as: viewer });

		expect(await answer(res)).toEqual(refused("This device can only view and answer."));
	});

	it("Given a device that is not the owner, When it lists paired devices, Then the route's own refusal answers", async () => {
		const res = await send("/api/pairing/devices", { as: operator });

		expect(await answer(res)).toEqual(refused("Only the owner manages paired devices."));
	});

	it("Given a revoked device, When it calls again, Then the answer says it was revoked", async () => {
		const gone = await pair(DEVICE_SCOPES);
		const revoked = await send(`/api/pairing/devices/${gone.id}`, { method: "DELETE" });
		expect(await answer(revoked)).toEqual({ status: 200, body: { revoked: true } });

		expect(await answer(await send("/api/threads/feed", { as: gone }))).toEqual({
			status: 401,
			body: { message: "Authentication required", reason: "revoked" },
		});
	});

	it("Given a preview that is off, When its route is asked for signed out, Then the answer is a 404", async () => {
		expect(await answer(await send("/api/tool-clients", { as: null }))).toEqual({
			status: 404,
			body: { defined: false, code: "NOT_FOUND", status: 404, message: "This isn't available." },
		});
	});

	it("Given a body the contract refuses, When it is sent, Then the answer lists the fields", async () => {
		const res = await send("/api/pairing/redeem", { method: "POST", body: "{}", as: null });

		expect(await answer(res)).toEqual({
			status: 400,
			body: {
				defined: false,
				code: "BAD_REQUEST",
				status: 400,
				message: "Input validation failed",
				data: {
					issues: [
						{
							path: ["token"],
							message: "Invalid input: expected string, received undefined",
						},
					],
				},
			},
		});
	});

	it("Given the device cookie on another port's page, When it writes, Then it is refused as cross-site", async () => {
		const res = await send("/api/threads", {
			method: "POST",
			body: "{}",
			headers: { origin: "http://127.0.0.1:1" },
		});

		expect(await answer(res)).toEqual({
			status: 403,
			body: {
				statusCode: 403,
				error: "Forbidden",
				message: "Blocked a cross-site request that carried the device cookie.",
			},
		});
	});
});

const securityHeaders = (res: Response) => ({
	csp: Object.fromEntries(
		(res.headers.get("content-security-policy") ?? "")
			.split(";")
			.map((d) => d.split(" "))
			.map(([name, ...values]) => [name, values.join(" ")]),
	),
	...Object.fromEntries(
		[
			"cross-origin-embedder-policy",
			"cross-origin-opener-policy",
			"cross-origin-resource-policy",
			"origin-agent-cluster",
			"referrer-policy",
			"strict-transport-security",
			"x-content-type-options",
			"x-dns-prefetch-control",
			"x-download-options",
			"x-frame-options",
			"x-permitted-cross-domain-policies",
			"x-powered-by",
			"x-xss-protection",
		].map((name) => [name, res.headers.get(name)]),
	),
});

const SECURE = {
	csp: {
		"default-src": "'self'",
		"script-src": "'self' 'unsafe-inline'",
		"script-src-attr": "'none'",
		"style-src": "'self' 'unsafe-inline'",
		"img-src": "'self' data: blob:",
		"font-src": "'self' data:",
		"connect-src": "'self'",
		"worker-src": "'self' blob:",
		"manifest-src": "'self'",
		"object-src": "'none'",
		"frame-src": "'none'",
		"frame-ancestors": "'none'",
		"base-uri": "'self'",
		"form-action": "'self'",
	},
	"cross-origin-embedder-policy": null,
	"cross-origin-opener-policy": "same-origin",
	"cross-origin-resource-policy": "same-origin",
	"origin-agent-cluster": "?1",
	"referrer-policy": "no-referrer",
	"strict-transport-security": null,
	"x-content-type-options": "nosniff",
	"x-dns-prefetch-control": "off",
	"x-download-options": "noopen",
	"x-frame-options": "DENY",
	"x-permitted-cross-domain-policies": "none",
	"x-powered-by": null,
	"x-xss-protection": "0",
};

describe("headers", () => {
	it.each([
		["a refusal of a foreign origin", "/api/threads/feed", { origin: "http://evil.example" }, 403],
		["a route's answer", "/api/threads/feed", {}, 200],
		["the web page", "/", {}, 200],
		["a path no route has", "/api/no-such-route", {}, 404],
	])("Given %s, When it is sent, Then it carries the security headers", async (_name, path, headers, status) => {
		const res = await send(path, { headers });

		expect(res.status).toBe(status);
		expect(securityHeaders(res)).toEqual(SECURE);
	});

	it("Given a client that takes gzip, When a large answer and a small one come, Then only the large one is compressed", async () => {
		const gzip = { "accept-encoding": "gzip" };
		const large = await send("/api/openapi.json", { headers: gzip });
		const small = await send("/health/live", { headers: gzip });

		expect([large.headers.get("content-encoding"), large.headers.get("vary")]).toEqual(["gzip", "Accept-Encoding"]);
		expect([small.headers.get("content-encoding"), small.headers.get("vary")]).toEqual([null, "Accept-Encoding"]);
	});
});

describe("the web page", () => {
	const served = async (path: string) => {
		const res = await send(path, { as: null });
		return {
			status: res.status,
			type: res.headers.get("content-type"),
			cache: res.headers.get("cache-control"),
			body: await res.text(),
		};
	};
	const page = { status: 200, type: "text/html; charset=utf-8", cache: "public, max-age=0", body: PAGE };

	it.each(["/", "/threads/anything", "/assets/gone.js"])(
		"Given %s, When it is asked for signed out, Then the page answers",
		async (path) => {
			const got = await served(path);
			expect({ ...got, type: got.type?.toLowerCase() }).toEqual(page);
		},
	);

	it("Given a file named by its hash, When it is asked for, Then it may be kept for a year", async () => {
		const got = await served("/assets/app-abc123.js");

		expect({ ...got, type: got.type?.toLowerCase() }).toEqual({
			status: 200,
			type: "text/javascript; charset=utf-8",
			cache: "public, max-age=31536000, immutable",
			body: SCRIPT,
		});
	});

	it("Given the API's root, When it is asked for, Then it names the service, not the page", async () => {
		expect(await answer(await send("/api", { as: null }))).toEqual({
			status: 200,
			body: { name: "PrismaLens API", version: expect.stringMatching(/^\d+\.\d+\.\d+/), docs: "/api" },
		});
	});
});

/** What a proxy in front of the app adds to a request from another computer. */
const PROXIED = { "x-forwarded-for": "100.64.0.7" };

const ticketOf = async (as: Device, key = as.terminalKey, headers: Record<string, string> = {}) =>
	answer(await send("/api/terminal/ticket", { method: "POST", body: JSON.stringify({ key }), as, headers }));
const notHere = (reason: string) => ({
	status: 403,
	body: {
		defined: false,
		code: "FORBIDDEN",
		status: 403,
		message: "The terminal opens only on the host.",
		data: { reason },
	},
});

describe("a browser paired from another computer", () => {
	it("Given it may do everything, When it asks for a terminal, Then it gets no key, ticket or socket, and this computer's browser does", async () => {
		const remote = await pair(OPERATOR_SCOPES, PROXIED);
		expect(remote.terminalKey).toBeUndefined();

		const availability = await send("/api/terminal/availability", {
			method: "POST",
			body: JSON.stringify({ key: owner.terminalKey }),
			as: remote,
			headers: PROXIED,
		});
		expect(await answer(availability)).toEqual({ status: 200, body: { available: false, reason: "not-host" } });
		expect(await ticketOf(remote, owner.terminalKey, PROXIED)).toEqual(notHere("not-host"));
		expect(await upgrade(`?ticket=${await ticket()}`, base, owner.cookie, PROXIED)).toBe(403);
		expect(await upgrade(`?ticket=${await ticket()}`, base, owner.cookie)).toBe(101);
	});
});

/** An event stream left open: what has arrived, and when the app ends it. */
async function follow(path: string, as: Device) {
	const gone = new AbortController();
	const res = await send(path, { as, signal: gone.signal });
	const text = new TextDecoder();
	let seen = "";
	const ended = (async () => {
		try {
			for await (const chunk of res.body as ReadableStream<Uint8Array>)
				seen += text.decode(chunk, { stream: true });
		} catch {}
		return "ended";
	})();
	return { status: res.status, seen: () => seen, ended, leave: () => gone.abort() };
}

/** `ended`, or "open" when the app has not closed it in time: under the terminal's own 15 s re-check. */
const soon = (ended: Promise<unknown>) =>
	Promise.race([ended, new Promise((done) => setTimeout(() => done("open"), 5_000).unref())]);

/** The host's own shell, open in this browser and proven to run a command. */
async function shell(as: Device) {
	const minted = await ticketOf(as);
	const socket = new WebSocket(
		`ws://127.0.0.1:${port}/api/terminal/socket?ticket=${(minted.body as { ticket: string }).ticket}`,
		{ origin: base, headers: { cookie: as.cookie } },
	);
	let out = "";
	socket.on("message", (data) => {
		out += String(data);
	});
	const closed = new Promise((done) => socket.once("close", () => done("closed")));
	await new Promise((done, fail) => socket.once("open", done).once("error", fail));
	socket.send(JSON.stringify({ t: "in", d: "echo pl-$((6*7))\r" }));
	await vi.waitFor(() => expect(out).toContain("pl-42"), { timeout: 10_000 });
	return { socket, closed };
}

describe("removing one of two browsers", () => {
	it("Given both have streams and one a terminal, When that one is removed, Then all it held ends and is refused, and the other carries on", async () => {
		const kept = await pair(OPERATOR_SCOPES);
		const gone = await pair(OPERATOR_SCOPES);
		const word = "parity-held";
		const started = await send("/api/threads", {
			method: "POST",
			as: kept,
			body: JSON.stringify({ subject: { kind: "none" }, text: word, harness: "opencode" }),
		});
		const { threadId } = (await started.json()) as { threadId: string };
		await vi.waitFor(
			async () =>
				expect((await prisma.thread.findUniqueOrThrow({ where: { id: threadId } })).status).toBe("running"),
			{ timeout: 30_000, interval: 100 },
		);
		const stream = `/api/threads/${threadId}/stream?v=2`;
		const mine = [await follow("/api/live/changes", kept), await follow(stream, kept)];
		const theirs = [await follow("/api/live/changes", gone), await follow(stream, gone)];
		const terminal = await shell(gone);
		const spare = (await ticketOf(gone)).body as { ticket: string };
		const after = (await send("/api/threads/feed", { as: gone })).headers.get("x-pl-live-cursor") as string;

		const removed = await send(`/api/pairing/devices/${gone.id}`, { method: "DELETE" });
		expect(await answer(removed)).toEqual({ status: 200, body: { revoked: true } });

		const revoked = { status: 401, body: { message: "Authentication required", reason: "revoked" } };
		expect(await Promise.all(theirs.map((s) => soon(s.ended)))).toEqual(["ended", "ended"]);
		expect(await soon(terminal.closed)).toBe("closed");
		expect(await answer(await send("/api/threads/feed", { as: gone }))).toEqual(revoked);
		expect(await answer(await send(`/api/threads/${threadId}/cancel`, { method: "POST", as: gone }))).toEqual(revoked);
		expect(await answer(await send(`/api/live/changes?after=${after}`, { as: gone }))).toEqual(revoked);
		expect(await answer(await send(stream, { as: gone }))).toEqual(revoked);
		expect(await upgrade(`?ticket=${spare.ticket}`, base, gone.cookie)).toBe(403);
		expect(await ticketOf(gone)).toEqual(revoked);

		for (const on of [false, true])
			expect((await send("/api/previews/message-queue", { method: "PUT", as: kept, body: JSON.stringify({ on }) })).status).toBe(200);
		await vi.waitFor(() => expect(mine[0]?.seen()).toContain('"previews"'), { timeout: 5_000 });
		expect(await Promise.race([...mine.map((s) => s.ended), Promise.resolve("open")])).toBe("open");
		expect((await send("/api/threads/feed", { as: kept })).status).toBe(200);
		expect((await send(`/api/threads/${threadId}/cancel`, { method: "POST", as: kept })).status).toBe(200);
		releaseRun(word, join(site, "agent-state"));
		for (const s of mine) s.leave();
	});
});

// Last: it stops the process.
describe("a stop while a stream is open", () => {
	it("Given an open change stream, When the launcher asks for a stop, Then the stream ends, the process leaves and the lock is released", async () => {
		const res = await send("/api/live/changes");
		const reader = (res.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		const lock = join(home, "run", "prismalens.lock");
		expect(existsSync(lock)).toBe(true);

		const over = (async () => {
			try {
				while (!(await reader.read()).done);
			} catch {}
			return "over";
		})();
		child.send(LAUNCHER_STOP_MESSAGE);
		// Under the forced exit's 10 s: only an orderly stop is this quick.
		const late = new Promise((done) => setTimeout(() => done("still running"), 8_000).unref());

		expect(await Promise.race([Promise.all([over, exited.then(() => "exited")]), late])).toEqual(["over", "exited"]);
		expect(existsSync(lock)).toBe(false);
	});
});
