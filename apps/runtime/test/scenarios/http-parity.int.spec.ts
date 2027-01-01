// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a client gets over the wire from the built entry point, as a process of its own: the
 * middleware, static files, event streams, terminal socket and stop that the scenario harness
 * leaves out. It runs `dist`, so build the package first.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createPairingLink, DEVICE_SCOPES, OPERATOR_SCOPES, prismaPairingStore, READ_SCOPE } from "../../src/host/auth/index.js";
import { LAUNCHER_STOP_MESSAGE } from "../../src/host/config/index.js";
import { prisma } from "../../src/store/index.js";

vi.setConfig({ testTimeout: 30_000 });

const PAGE = "<!doctype html><title>parity</title>";
const SCRIPT = "export {};\n";
const home = process.env.PRISMALENS_HOME as string;
const site = mkdtempSync(join(tmpdir(), "pl-parity-site-"));

let child: ChildProcess | undefined;
let exited: Promise<NodeJS.Signals | number | null>;
/** Why the process is gone, once it is. */
let gone: string | undefined;
/** The process's own log records, which it prints as it writes them. */
let printed = "";
let port = 0;
let base = "";

interface Device {
	id: string;
	cookie: string;
	key: string;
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

async function pair(scopes: readonly string[]): Promise<Device> {
	const link = await createPairingLink(prismaPairingStore(prisma), { label: "parity", scopes });
	const res = await fetch(`${base}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: base },
		body: JSON.stringify({ token: link.token, name: "parity" }),
	});
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."));
	if (res.status !== 200 || !cookie) throw new Error(`pairing failed: ${res.status}`);
	const body = (await res.json()) as { device: { id: string }; deviceKey: string; terminalKey?: string };
	return { id: body.device.id, cookie: cookie.split(";")[0] as string, key: body.deviceKey, terminalKey: body.terminalKey };
}

beforeAll(async () => {
	mkdirSync(join(site, "assets"));
	writeFileSync(join(site, "index.html"), PAGE);
	writeFileSync(join(site, "assets", "app-abc123.js"), SCRIPT);
	// The host's shell, without the clock job's libfaketime: under it a login file's `locale` never returns.
	const shellFile = join(site, "shell");
	writeFileSync(shellFile, `#!/bin/sh\nunset LD_PRELOAD\nexec "${process.env.SHELL || "/bin/sh"}" "$@"\n`, { mode: 0o755 });
	port = await freePort();
	base = `http://127.0.0.1:${port}`;
	const logs = join(home, "logs");
	const spawned = spawn(process.execPath, [resolve("dist/src/bootstrap/main.js")], {
		env: {
			...process.env,
			SHELL: shellFile,
			NODE_ENV: "production",
			PRISMALENS_HOST: "127.0.0.1",
			PRISMALENS_PORT: String(port),
			PRISMALENS_STATIC_DIR: site,
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			PRISMALENS_LOG_FILE_LOCATION: logs,
			PRISMALENS_LOG_FILE_NAME: "prismalens.log",
			PRISMALENS_LOG_LEVEL: "info",
			PRISMALENS_LOG_CONSOLE: "verbose",
			PRISMALENS_RUN_MODE: "",
		},
		stdio: ["ignore", "pipe", "inherit", "ipc"],
		windowsHide: true,
	});
	child = spawned;
	spawned.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
		printed += chunk;
	});
	spawned.on("error", (error) => {
		gone = error.message;
	});
	// `close`, not `exit`: it also follows a failed spawn, and comes after the last of stdout.
	exited = new Promise((done) =>
		spawned.once("close", (code, signal) => {
			gone ??= `exited with ${signal ?? code}`;
			done(signal ?? code);
		}),
	);
	// Its own record, written after it listens: another process on the port cannot stand in.
	const listening = `PrismaLens API running on ${base} (`;
	const deadline = performance.now() + 90_000;
	// Stdout can split the record, so wait for its end too.
	const recorded = () => {
		const at = printed.indexOf(listening);
		return at >= 0 && printed.indexOf(`logs: ${logs})`, at) >= 0;
	};
	while (!recorded()) {
		if (gone) throw new Error(`the API did not start: ${gone}`);
		if (performance.now() > deadline) throw new Error(`no listening record in 90 s: ${printed}`);
		await new Promise((done) => setTimeout(done, 100));
	}
	const ready = await fetch(`${base}/api/health/ready`);
	expect({ status: ready.status, body: await ready.text() }).toEqual({ status: 200, body: '{"ready":true}' });
	owner = await pair(OPERATOR_SCOPES);
	operator = await pair(DEVICE_SCOPES);
	viewer = await pair([READ_SCOPE]);
}, 120_000);

afterAll(async () => {
	if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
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
			...(as ? { cookie: as.cookie, [DEVICE_KEY_HEADER]: as.key } : {}),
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
const previewsCursor = (all: unknown[]) =>
	(all as Frame[]).find((f) => f.topics?.includes("previews"))?.cursor as string;
const seq = (cursor: string) => Number(cursor.split(".")[1]);

const SCHEDULE = {
	name: "replayed",
	repositoryId: null,
	brief: "Say hello.",
	recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
	harness: "claude-code",
	model: null,
	effort: null,
	accessLevel: null,
	missedPolicy: "skip",
	catchUpMinutes: 60,
};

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
		const cursorNow = async () => (await send("/api/threads/feed")).headers.get("x-pl-live-cursor") as string;
		const current = await cursorNow();
		// Startup announces the previews too, so the baseline is taken past that frame.
		const epoch = current.split(".")[0];
		const baseline = previewsCursor((await dataUntil(`/api/live/changes?after=${epoch}.0`, previewsFrame)).all);
		const set = await send("/api/previews/sideways-questions", { method: "PUT", body: '{"on":true}' });
		expect(set.status).toBe(200);

		const first = previewsCursor((await dataUntil(`/api/live/changes?after=${baseline}`, previewsFrame)).all);
		// Written once the first change has its own frame, so a replay has two to give back.
		const made = await send("/api/schedules", { method: "POST", body: JSON.stringify(SCHEDULE) });
		expect(made.status).toBe(200);
		const schedules = (all: unknown[]) => (all as Frame[]).find((f) => f.topics?.includes("schedules"));
		const second = schedules((await dataUntil(`/api/live/changes?after=${first}`, (a) => !!schedules(a))).all) as Frame;

		// A replay ends at the server's own cursor; one that a new change raced is read again.
		let replay: Frame;
		let last: string;
		do {
			last = await cursorNow();
			const { all } = await dataUntil(`/api/live/changes?after=${baseline}`, (a) => (a as Frame[]).some((f) => f.topics));
			replay = (all as Frame[]).find((f) => f.topics) as Frame;
		} while (last !== (await cursorNow()));

		expect([seq(baseline) < seq(first), seq(first) < seq(second.cursor), seq(second.cursor) <= seq(last)]).toEqual([true, true, true]);
		expect(replay.topics).toEqual(expect.arrayContaining(["previews", "schedules"]));
		expect(replay.cursor).toBe(last);
		expect((await send("/api/health/live", { as: null })).status).toBe(200);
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
function upgrade(query: string, origin: string, cookie: string): Promise<number | undefined> {
	return new Promise((done, fail) => {
		const socket = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/socket${query}`, {
			origin,
			headers: { cookie },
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

		expect({
			short: res.headers.get("x-ratelimit-limit-short"),
			shortLeft: res.headers.get("x-ratelimit-remaining-short"),
			shortReset: res.headers.get("x-ratelimit-reset-short"),
			medium: res.headers.get("x-ratelimit-limit-medium"),
			mediumLeft: res.headers.get("x-ratelimit-remaining-medium"),
			mediumReset: res.headers.get("x-ratelimit-reset-medium"),
		}).toEqual({ short: "10", shortLeft: "9", shortReset: "1", medium: "60", mediumLeft: "59", mediumReset: "60" });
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

		expect(await answer(res)).toEqual(refused("This device can view and answer, not start runs."));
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
		const small = await send("/api/health/live", { headers: gzip });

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

/** What the app does to something it holds open: `ended`, or `open` once 5 s pass, under the terminal's own 15 s re-check. */
const soon = (ended: Promise<unknown>) =>
	Promise.race([ended.then(() => "ended"), new Promise((done) => setTimeout(() => done("open"), 5_000).unref())]);

/** An open change stream; `ended` settles when the app closes it. */
async function follow(as: Device) {
	const left = new AbortController();
	const res = await send("/api/live/changes", { as, signal: left.signal });
	expect([res.status, res.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
	const reader = (res.body as ReadableStream<Uint8Array>).getReader();
	expect((await reader.read()).done).toBe(false);
	const ended = (async () => {
		try {
			while (!(await reader.read()).done);
		} catch {}
	})();
	return { ended, leave: () => left.abort() };
}

async function terminalOf(as: Device) {
	const res = await send("/api/terminal/ticket", { method: "POST", body: JSON.stringify({ key: as.terminalKey }), as });
	const { ticket: minted } = (await res.json()) as { ticket: string };
	const socket = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/socket?ticket=${minted}`, {
		origin: base,
		headers: { cookie: as.cookie },
	});
	const ended = new Promise((done) => socket.once("close", done));
	await new Promise((done, fail) => socket.once("open", done).once("error", fail));
	return { ended };
}

describe("removing a browser that has streams open", () => {
	it("Given two browsers with a stream, one with a terminal, When that one is removed, Then its stream and terminal end and the other's stays", async () => {
		const kept = await pair(OPERATOR_SCOPES);
		const gone = await pair(OPERATOR_SCOPES);
		const mine = await follow(kept);
		const theirs = await follow(gone);
		const terminal = await terminalOf(gone);

		const removed = await send(`/api/pairing/devices/${gone.id}`, { method: "DELETE" });

		expect(await answer(removed)).toEqual({ status: 200, body: { revoked: true } });
		expect(await Promise.all([soon(theirs.ended), soon(terminal.ended)])).toEqual(["ended", "ended"]);
		expect(await soon(mine.ended)).toBe("open");
		mine.leave();
	});

	it("Given a browser that removes itself, When it asks, Then it gets its answer and its stream ends", async () => {
		const self = await pair(OPERATOR_SCOPES);
		const stream = await follow(self);

		const removed = await send(`/api/pairing/devices/${self.id}`, { method: "DELETE", as: self });

		expect(await answer(removed)).toEqual({ status: 200, body: { revoked: true } });
		expect(await soon(stream.ended)).toBe("ended");
	});
});

// Last: it stops the process.
describe("a stop while a stream is open", () => {
	it("Given an open change stream, When the launcher asks for a stop, Then the stream ends, the process leaves and the lock is released", async () => {
		const res = await send("/api/live/changes");
		expect([res.status, res.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
		const reader = (res.body as ReadableStream<Uint8Array>).getReader();
		const text = new TextDecoder();
		let opening = "";
		while (!/^data: .*\n/m.test(opening)) {
			const { value, done } = await reader.read();
			if (done) break;
			opening += text.decode(value, { stream: true });
		}
		expect(JSON.parse(/^data: (.*)$/m.exec(opening)?.[1] ?? "null")).toEqual({
			beat: true,
			cursor: expect.stringMatching(CURSOR),
		});
		const lock = join(home, "run", "prismalens.lock");
		expect(existsSync(lock)).toBe(true);

		const over = (async () => {
			try {
				while (!(await reader.read()).done);
			} catch {}
			return "over";
		})();
		child?.send(LAUNCHER_STOP_MESSAGE);
		// Under the forced exit's 10 s: only an orderly stop is this quick.
		const late = new Promise((done) => setTimeout(() => done("still running"), 8_000).unref());

		// The stop re-raises its signal, which Windows reports as exit code 1.
		const ending = process.platform === "win32" ? 1 : "SIGTERM";
		expect(await Promise.race([Promise.all([over, exited]), late])).toEqual(["over", ending]);
		// Only the shutdown hook writes this: an abrupt exit removes the lock too, without it.
		expect(printed).toContain("Workspace lock released on SIGTERM");
		expect(existsSync(lock)).toBe(false);
	});
});
