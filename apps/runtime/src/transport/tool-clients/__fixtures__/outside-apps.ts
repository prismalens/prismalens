// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Drives the outside apps feature as an app and as the person's browser do, over real loopback HTTP. */
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import {
	createServer,
	type IncomingHttpHeaders,
	request,
	type Server,
} from "node:http";
import {
	createServer as createTcpServer,
	connect as dial,
	type Server as TcpServer,
} from "node:net";
import { vi } from "vitest";
import { now } from "../../../host/clock.js";
import { homeTree } from "../../../host/config/index.js";
import { previewKey } from "../../../host/previews/preview-state.js";
import { PreviewsService } from "../../../host/previews/previews.service.js";
import { prisma as database } from "../../../store/index.js";
import {
	resolveMigrationsDir,
	runMigrations,
} from "../../../store/migrator/index.js";
import { PrismaService } from "../../../store/prisma/prisma.service.js";
import { OutsideAppsService } from "../outside-apps.service.js";
import {
	type ToolClientLimits,
	ToolClientsService,
} from "../tool-clients.service.js";

/** The fields the specs read of whatever was answered. */
export interface Answered {
	continueTo: string;
	code: string;
	statusCode: number;
	message: string;
	resource: string;
	client_id: string;
	access_token: string;
	refresh_token: string;
	expires_in: number;
	error: string;
	result: {
		serverInfo?: { name: string };
		content: { type: string; text: string }[];
		tools: { name: string; description?: string }[];
		isError?: boolean;
	};
}

/** A stand-in holding only what this fixture reaches; the members given are still type-checked. */
const part = <T>(given: Partial<T>): T => given as T;

export const HTTPS_ORIGIN = "https://box.example.test";
export const HOSTS = ["127.0.0.1", "::1"] as const;
export const prisma = new PrismaService();

export const endedFile = () => homeTree.endedAppSignIns();

export interface Reply {
	status: number;
	headers: IncomingHttpHeaders;
	text: string;
	json: Answered;
}

export interface Send {
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	host?: "127.0.0.1" | "::1";
}

/** One request on its own connection; the Host header is `localhost:<port>` unless given. */
export function send(
	port: number,
	path: string,
	init: Send = {},
): Promise<Reply> {
	return new Promise((resolve, reject) => {
		const req = request(
			{
				host: init.host ?? "127.0.0.1",
				port,
				path,
				method: init.method ?? "GET",
				agent: false,
				headers: {
					host: `localhost:${port}`,
					...(init.body === undefined
						? {}
						: { "content-length": String(Buffer.byteLength(init.body)) }),
					...init.headers,
				},
			},
			(res) => {
				let text = "";
				res.setEncoding("utf8");
				res.on("data", (chunk) => {
					text += chunk;
				});
				res.on("end", () => {
					const data = text.startsWith("{")
						? text
						: text
								.split("\n")
								.find((l) => l.startsWith("data: "))
								?.slice(6);
					let json: unknown = null;
					try {
						json = data ? JSON.parse(data) : null;
					} catch {}
					resolve({
						status: res.statusCode as number,
						headers: res.headers,
						text,
						json: json as Answered,
					});
				});
			},
		);
		req.setTimeout(10_000, () =>
			req.destroy(new Error(`no answer from ${path}`)),
		);
		req.on("error", reject);
		req.end(init.body);
	});
}

/** Whether something accepts a connection there. */
export function accepts(
	port: number,
	host: "127.0.0.1" | "::1" = "127.0.0.1",
): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = dial(port, host);
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});
}

export const acceptsOn = async (port: number) => [
	await accepts(port, "127.0.0.1"),
	await accepts(port, "::1"),
];

const held: TcpServer[] = [];

/** Holds a port as another program would. Null: someone else has it. */
export function hold(
	port: number,
	host: "127.0.0.1" | "::1" = "127.0.0.1",
): Promise<TcpServer | null> {
	return new Promise((resolve, reject) => {
		const server = createTcpServer((socket) => socket.destroy());
		server.once("error", (error: NodeJS.ErrnoException) => {
			// Anything else would fail on every port, and `freePair` would search for ever.
			if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(null);
			else reject(error);
		});
		server.listen({ port, host, exclusive: true }, () => {
			held.push(server);
			resolve(server);
		});
	});
}

export const release = (server: TcpServer) =>
	new Promise<void>((resolve) => {
		server.close(() => resolve());
	});

async function isFree(port: number): Promise<boolean> {
	const found: TcpServer[] = [];
	for (const host of HOSTS) {
		const server = await hold(port, host);
		if (server) found.push(server);
	}
	await Promise.all(found.map(release));
	return found.length === HOSTS.length;
}

const WORKERS = 32;
const PORTS_EACH = 375;

/**
 * A port from the share of one test worker, so no file running beside this one opens it between
 * `freePair` and the app. All are below the ports systems hand out themselves.
 */
export const somePort = (
	worker = Number(process.env.VITEST_POOL_ID),
	at = Math.random(),
) => 20_000 + (worker % WORKERS) * PORTS_EACH + Math.floor(at * PORTS_EACH);

export async function freePair(): Promise<{ local: number; https: number }> {
	for (;;) {
		const local = somePort();
		const https = somePort();
		if (local !== https && (await isFree(local)) && (await isFree(https)))
			return { local, https };
	}
}

/** The first pair from 6474/6475 up, in steps of two, that nothing holds. */
export async function firstFreePair(): Promise<{
	local: number;
	https: number;
}> {
	for (let local = 6474; ; local += 2)
		if ((await isFree(local)) && (await isFree(local + 1)))
			return { local, https: local + 1 };
}

export async function storePorts(ports: {
	local: number;
	https: number;
}): Promise<void> {
	const value = JSON.stringify(ports);
	await prisma.setting.upsert({
		where: { key: "toolClients.ports" },
		update: { value, type: "json" },
		create: { key: "toolClients.ports", value, type: "json" },
	});
}

export async function storedPorts(): Promise<unknown> {
	const row = await prisma.setting.findUnique({
		where: { key: "toolClients.ports" },
	});
	return row ? JSON.parse(row.value) : null;
}

export interface Running {
	service: OutsideAppsService;
	clients: ToolClientsService;
	page: Server;
	pagePort: number;
	pageOrigin: string;
	stop(): Promise<void>;
}

const running: Running[] = [];

/** A started feature over the test's database, with a server standing for the app's own address. */
export async function start(): Promise<Running> {
	let service: OutsideAppsService;
	const page = createServer((req, res) => {
		const signIn = service.signIn(
			req.url?.startsWith("/connect/https") ? "https" : "local",
		);
		if (!signIn) {
			res.writeHead(503).end();
			return;
		}
		try {
			signIn.page(req, res);
		} catch {
			res.writeHead(500).end();
		}
	});
	page.listen(0, "127.0.0.1");
	await once(page, "listening");
	const { port } = page.address() as { port: number };
	const clients = new ToolClientsService(prisma);
	const atBoot: (() => Promise<void>)[] = [];
	const previews = new PreviewsService(prisma);
	type Deps = ConstructorParameters<typeof OutsideAppsService>;
	service = new OutsideAppsService(
		prisma,
		clients,
		part<Deps[2]>({
			server: page,
		}),
		// No thread can start here: that needs the whole app.
		part<Deps[3]>({ cancelQueued: async () => {}, prune: async () => {} }),
		part<Deps[4]>({ of: () => part<ReturnType<Deps[4]["of"]>>({}) }),
		part<Deps[5]>({ outside: () => [] }),
		previews,
		part<Deps[7]>({
			onBoot: (hook: () => Promise<void>) => atBoot.push(hook),
		}),
	);
	let stopped = false;
	const made: Running = {
		service,
		clients,
		page,
		pagePort: port,
		pageOrigin: `http://localhost:${port}`,
		async stop() {
			if (stopped) return;
			stopped = true;
			await service.close();
			page.closeAllConnections();
			await new Promise<void>((resolve) => {
				page.close(() => resolve());
			});
		},
	};
	running.push(made);
	for (const hook of atBoot) await hook();
	await previews.reconcile();
	return made;
}

export async function connectDatabase(): Promise<void> {
	await runMigrations({ migrationsDir: resolveMigrationsDir(), log: () => {} });
	await prisma.$connect();
}

/** What the switch in Settings, Previews stores; the running app is not told. */
export async function storeSwitch(on: boolean | string): Promise<void> {
	const key = previewKey("connected-apps");
	const row = { value: String(on), type: "boolean", category: "previews" };
	await prisma.setting.upsert({
		where: { key },
		create: { key, ...row },
		update: row,
	});
}

/** A clean database, no ended file, the switch on, and a pair of free ports of this test's own. */
export async function fresh(): Promise<{ local: number; https: number }> {
	await database.toolClientRecord.deleteMany({});
	await prisma.toolClient.deleteMany({});
	await prisma.setting.deleteMany({ where: { key: "toolClients.ports" } });
	rmSync(endedFile(), { force: true });
	await storeSwitch(true);
	const ports = await freePair();
	await storePorts(ports);
	return ports;
}

export async function cleanUp(): Promise<void> {
	vi.useRealTimers();
	for (const one of running.splice(0)) await one.stop();
	await letGo();
	await storeSwitch(false);
}

/** Frees every port a test held. */
export async function letGo(): Promise<void> {
	await Promise.all(
		held
			.splice(0)
			.filter((s) => s.listening)
			.map(release),
	);
}

/** Fakes only Date, so sockets and timers stay real. */
export function freeze(at = "2026-06-01T10:00:00.000Z") {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(at));
}
export const advance = (ms: number) => vi.setSystemTime(now() + ms);

export interface Side {
	app: Running;
	address: "local" | "https";
	port: number;
	origin: string;
}

export const local = (app: Running, ports: { local: number }): Side => ({
	app,
	address: "local",
	port: ports.local,
	origin: `http://localhost:${ports.local}`,
});

export const https = (app: Running, ports: { https: number }): Side => ({
	app,
	address: "https",
	port: ports.https,
	origin: HTTPS_ORIGIN,
});

const hostHeaders = (side: Side): Record<string, string> =>
	side.address === "https"
		? { host: "box.example.test", "x-forwarded-proto": "https" }
		: {};

/** A request to an address's own port, as the app sends it. */
export const call = (side: Side, path: string, init: Send = {}) =>
	send(side.port, path, {
		...init,
		headers: { ...hostHeaders(side), ...init.headers },
	});

interface Cookie {
	name: string;
	value: string;
	path: string;
}

/** The person's browser on the app's own address: follows nothing by itself, keeps cookies by path. */
export class Browser {
	private jar: Cookie[] = [];
	/** Every cookie value it was ever given. */
	readonly seen: string[] = [];

	async get(
		side: Side,
		urlOrPath: string,
		also: Record<string, string> = {},
	): Promise<Reply> {
		const url = new URL(urlOrPath, side.app.pageOrigin);
		const cookie = this.jar
			.filter(
				(c) =>
					url.pathname === c.path ||
					url.pathname.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`),
			)
			.map((c) => `${c.name}=${c.value}`)
			.join("; ");
		const sent = [cookie, also.cookie].filter(Boolean).join("; ");
		const reply = await send(
			side.app.pagePort,
			`${url.pathname}${url.search}`,
			{
				headers: {
					host: `localhost:${side.app.pagePort}`,
					...hostHeaders(side),
					...also,
					...(sent ? { cookie: sent } : {}),
				},
			},
		);
		for (const raw of reply.headers["set-cookie"] ?? []) {
			const [pair = "", ...attributes] = raw.split(";").map((s) => s.trim());
			const name = pair.slice(0, pair.indexOf("="));
			const value = pair.slice(pair.indexOf("=") + 1);
			const attribute = (key: string) =>
				attributes
					.find((a) => a.toLowerCase().startsWith(`${key}=`))
					?.slice(key.length + 1);
			const path = attribute("path") ?? "/";
			const expires = attribute("expires");
			this.jar = this.jar.filter((c) => c.name !== name || c.path !== path);
			if (value && !(expires && Date.parse(expires) <= now())) {
				this.jar.push({ name, value, path });
				this.seen.push(value);
			}
		}
		return reply;
	}
}

export const REDIRECT = "http://127.0.0.1:43111/callback";
export const LIMITS: ToolClientLimits = {
	scope: "work",
	level: "auto",
	projects: null,
};

export const registerRaw = (
	side: Side,
	body: unknown,
	headers: Record<string, string> = {},
) =>
	call(side, "/register", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

export async function register(
	side: Side,
	name = "Claude Code",
	redirect = REDIRECT,
): Promise<string> {
	const reply = await registerRaw(side, {
		client_name: name,
		redirect_uris: [redirect],
	});
	if (reply.status !== 201)
		throw new Error(`register answered ${reply.status}: ${reply.text}`);
	return reply.json.client_id;
}

export function pkce() {
	const verifier = randomBytes(32).toString("base64url");
	return {
		verifier,
		challenge: createHash("sha256").update(verifier).digest("base64url"),
	};
}

export interface Opened {
	status: number;
	location: string | undefined;
	/** The request's id when the browser was sent to the person's question; else null. */
	uid: string | null;
	/** The `error` on the address it was sent to. */
	error: string | null;
	state: string;
	verifier: string;
}

/** The browser opening a sign-in. A parameter given as null is left out. */
export async function openSignIn(
	side: Side,
	browser: Browser,
	clientId: string,
	over: Record<string, string | null> = {},
): Promise<Opened> {
	const { verifier, challenge } = pkce();
	const state = randomBytes(8).toString("hex");
	const params = {
		response_type: "code",
		client_id: clientId,
		redirect_uri: REDIRECT,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state,
		...over,
	};
	const query = new URLSearchParams(
		Object.entries(params).filter((e): e is [string, string] => e[1] !== null),
	);
	const reply = await browser.get(
		side,
		`/connect/${side.address}/auth?${query}`,
	);
	const location = reply.headers.location;
	const to = location ? new URL(location, side.app.pageOrigin) : null;
	const uid =
		to?.pathname.match(
			new RegExp(`^/connect/${side.address}/requests/([^/]+)$`),
		)?.[1] ?? null;
	return {
		status: reply.status,
		location,
		uid,
		error: to?.searchParams.get("error") ?? null,
		state,
		verifier,
	};
}

export async function decide(
	side: Side,
	uid: string | null,
	limits: ToolClientLimits | null,
): Promise<string | null> {
	if (!uid) throw new Error("the browser was never sent to a request");
	const signIn = side.app.service.signIn(side.address);
	if (!signIn) throw new Error(`no sign-in server for ${side.address}`);
	return (await signIn.decide(uid, limits))?.continueTo ?? null;
}

export const tokenRequest = (side: Side, form: Record<string, string>) =>
	call(side, "/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(form).toString(),
	});

export interface Allowed {
	clientId: string;
	code: string;
	verifier: string;
	browser: Browser;
}

/** Opens, allows and goes on, up to the code the app has not collected yet. */
export async function allow(
	side: Side,
	opts: {
		clientId?: string;
		limits?: ToolClientLimits;
		browser?: Browser;
	} = {},
): Promise<Allowed> {
	const clientId = opts.clientId ?? (await register(side));
	const browser = opts.browser ?? new Browser();
	const opened = await openSignIn(side, browser, clientId);
	const next = await decide(side, opened.uid, opts.limits ?? LIMITS);
	if (!next) throw new Error("decide gave no address");
	const done = await browser.get(side, next);
	const code = done.headers.location
		? new URL(done.headers.location).searchParams.get("code")
		: null;
	if (!code)
		throw new Error(
			`no code: ${done.status} ${done.headers.location ?? done.text}`,
		);
	return { clientId, code, verifier: opened.verifier, browser };
}

export const exchange = (
	side: Side,
	a: Allowed,
	over: Record<string, string> = {},
) =>
	tokenRequest(side, {
		grant_type: "authorization_code",
		code: a.code,
		client_id: a.clientId,
		code_verifier: a.verifier,
		redirect_uri: REDIRECT,
		...over,
	});

export interface SignedIn extends Allowed {
	access: string;
	refresh: string;
}

export async function signIn(
	side: Side,
	opts: Parameters<typeof allow>[1] = {},
): Promise<SignedIn> {
	const allowed = await allow(side, opts);
	const reply = await exchange(side, allowed);
	if (reply.status !== 200)
		throw new Error(`token answered ${reply.status}: ${reply.text}`);
	return {
		...allowed,
		access: reply.json.access_token,
		refresh: reply.json.refresh_token,
	};
}

export const refresh = (side: Side, a: { clientId: string; refresh: string }) =>
	tokenRequest(side, {
		grant_type: "refresh_token",
		refresh_token: a.refresh,
		client_id: a.clientId,
	});

export const revoke = (side: Side, clientId: string, token: string) =>
	call(side, "/revoke", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ token, client_id: clientId }).toString(),
	});

export const INITIALIZE = JSON.stringify({
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "test", version: "1" },
	},
});

export const MCP_HEADERS = {
	"content-type": "application/json",
	accept: "application/json, text/event-stream",
};

export const mcp = (
	side: Side,
	token: string | null,
	headers: Record<string, string> = {},
	body = INITIALIZE,
) =>
	call(side, "/mcp", {
		method: "POST",
		headers: {
			...MCP_HEADERS,
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		body,
	});

export const statuses = async (side: Side, tokens: string[]) =>
	Promise.all(tokens.map(async (t) => (await mcp(side, t)).status));

export const onlyClient = () => prisma.toolClient.findFirstOrThrow({});

export const events = async () =>
	(
		await prisma.toolClientEvent.findMany({
			orderBy: [{ at: "asc" }, { what: "asc" }],
		})
	).map(({ by, what, reason }) => ({
		by,
		what,
		reason,
	}));
