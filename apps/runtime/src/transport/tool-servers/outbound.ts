// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lookup as dnsLookup } from "node:dns/promises";
/**
 * Every connection PrismaLens makes for a person's tool server. The rule is checked where the
 * socket opens, on the addresses it then uses, so a changed name or a redirect can't pass it.
 */
import { readFile } from "node:fs/promises";
import { BlockList, isIP, isIPv4, isIPv6, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { getCACertificates } from "node:tls";
import {
	buildConnector,
	type Dispatcher,
	EnvHttpProxyAgent,
	type RequestInit as SendInit,
	fetch as send,
} from "undici";
import { networkSettings } from "../../host/config/npm-network.mjs";

/** `server`: the address the person typed. `service`: one a service named, such as its sign-in. */
export type Reach = "server" | "service";

export interface ServerPlace {
	id: string;
	url: string;
	/** Whether it was inside the network when first reached; null before that. */
	inside: boolean | null;
	/** What the person allowed, as `host:port address`. */
	allowed: readonly string[];
}

export class Refused extends Error {
	constructor(
		/** `own`: PrismaLens itself. `http`: not secure. `ask`: inside the network, and nobody allowed it. */
		readonly code: "own" | "http" | "ask",
		readonly host: string,
		readonly port: number,
		readonly address: string,
		readonly who: Reach,
	) {
		super(`refused: ${code}`);
		this.name = "Refused";
	}
}

/** The connection never opened, so nothing was sent. */
class NotConnected extends Error {
	constructor(cause: unknown) {
		super("not connected", { cause });
		this.name = "NotConnected";
	}
}

function* causes(e: unknown): Generator<Error & { code?: string }> {
	for (let x = e; x instanceof Error; x = x.cause) yield x;
}
export function causeOf(e: unknown): Refused | null {
	for (const x of causes(e)) if (x instanceof Refused) return x;
	return null;
}

/** Failures before a request leaves, when a proxy opens the connection instead of `connector`. */
const NEVER_SENT = new Set([
	"ECONNREFUSED",
	"ENOTFOUND",
	"EAI_AGAIN",
	"UND_ERR_CONNECT_TIMEOUT",
	"UND_ERR_ABORTED",
	"UND_ERR_PRX_CONN",
	"UND_ERR_PRX_TLS",
]);
/** Whether a failed request may have reached the server; unknown counts as sent. */
export function wasSent(e: unknown): boolean {
	for (const x of causes(e))
		if (
			x instanceof NotConnected ||
			x instanceof Refused ||
			(x.code && NEVER_SENT.has(x.code))
		)
			return false;
	return true;
}

export type ReachProblem =
	"no-answer" | "name-not-found" | "certificate" | "proxy";
export function problemOf(e: unknown): ReachProblem {
	let direct = false;
	const codes: string[] = [];
	for (const x of causes(e)) {
		if (x instanceof NotConnected) direct = true;
		if (x.code) codes.push(x.code);
	}
	if (codes.some((c) => /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS/.test(c)))
		return "certificate";
	if (!direct && codes.some((c) => NEVER_SENT.has(c))) return "proxy";
	if (codes.some((c) => c === "ENOTFOUND" || c === "EAI_AGAIN"))
		return "name-not-found";
	return "no-answer";
}

const INSIDE = new BlockList();
for (const [net, bits] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["224.0.0.0", 3],
] as const)
	INSIDE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
	["::", 127],
	["fc00::", 7],
	["fe80::", 10],
	["fec0::", 10],
	["ff00::", 8],
	["2002::", 16],
	["64:ff9b:1::", 48],
] as const)
	INSIDE.addSubnet(net, bits, "ipv6");

/** An address without brackets or zone, and an IPv4 one written as IPv6 (mapped or NAT64) as IPv4. */
function plain(address: string): string {
	const a = address.replace(/^\[|\]$/g, "").split("%")[0] as string;
	if (!isIPv6(a)) return a;
	const short = new URL(`http://[${a}]`).hostname.slice(1, -1);
	const v4 = /^(?:::ffff:|64:ff9b::)([0-9a-f]{0,4}):([0-9a-f]{1,4})$/.exec(
		short,
	);
	if (!v4) return short;
	const [x, y] = [v4[1], v4[2]].map((h) => Number.parseInt(h || "0", 16)) as [
		number,
		number,
	];
	return [x >> 8, x & 255, y >> 8, y & 255].join(".");
}
export function isInside(address: string): boolean {
	const a = plain(address);
	return INSIDE.check(a, isIPv4(a) ? "ipv4" : "ipv6");
}
function isThisComputer(address: string): boolean {
	const a = plain(address);
	return a === "::1" || (isIPv4(a) && a.startsWith("127."));
}

const portOf = (u: URL) =>
	Number(u.port) || (u.protocol === "https:" ? 443 : 80);
const hostOf = (u: URL) => u.hostname.replace(/^\[|\]$/g, "");
/** Whether two hosts are one site as far as names alone show: the same, or one under the other. */
export const sameSite = (a: string, b: string) =>
	a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

type Connector = ReturnType<typeof buildConnector>;
type Network = Partial<
	Record<
		"HTTP_PROXY" | "HTTPS_PROXY" | "NO_PROXY" | "NODE_EXTRA_CA_CERTS",
		string
	>
>;
export interface OutboundDeps {
	/** Every address of a name. */
	lookup?: (host: string) => Promise<string[]>;
	/** PrismaLens's own ports, and the `name:port` it is reached by over HTTPS. */
	own: () => { ports: readonly number[]; names: readonly string[] };
	network?: () => Network;
	/** Opens a socket to one of the checked addresses. */
	dial?: (addresses: readonly string[], tls: { ca?: string[] }) => Connector;
}

const REDIRECTS = 5;

/** The MCP client tells an answer from text by the global `Response`, which undici's own is not. */
function asGlobal(res: Awaited<ReturnType<typeof send>>): Response {
	const { status, statusText } = res;
	return new Response(res.body as ReadableStream | null, {
		status,
		statusText,
		headers: [...res.headers],
	});
}

export class Outbound {
	private readonly agents = new Map<string, Dispatcher>();
	private readonly places = new Map<string, ServerPlace>();
	private readonly lookup: (host: string) => Promise<string[]>;
	private net:
		| Promise<{ settings: Network; tls: { ca?: string[] } }>
		| undefined;

	constructor(private readonly deps: OutboundDeps) {
		this.lookup =
			deps.lookup ??
			(async (host) =>
				(await dnsLookup(host, { all: true })).map((a) => a.address));
	}

	private addresses(host: string): Promise<string[]> {
		return isIP(host) ? Promise.resolve([host]) : this.lookup(host);
	}

	/** Whether every address of `place` is inside now; null when its name isn't found. */
	async insideNow(place: Pick<ServerPlace, "url">): Promise<boolean | null> {
		const at = await this.addresses(hostOf(new URL(place.url))).catch(() => []);
		return at.length ? at.every(isInside) : null;
	}

	/** The addresses `target` may be reached at now; throws `Refused`. */
	async check(place: ServerPlace, who: Reach, target: URL): Promise<string[]> {
		const host = hostOf(target);
		const port = portOf(target);
		const refuse = (code: Refused["code"], address: string) => {
			throw new Refused(code, host, port, address, who);
		};
		const own = this.deps.own();
		if (own.names.includes(`${host.toLowerCase()}:${port}`)) refuse("own", "");
		const at = await this.addresses(host);
		const mine = at.find((a) => own.ports.includes(port) && isOwnAddress(a));
		if (mine) refuse("own", mine);
		const inside = at.filter(isInside);
		const free =
			who === "server"
				? place.inside === null || (place.inside && inside.length === at.length)
				: place.inside !== false && (await this.insideNow(place)) === true;
		if (
			who === "service" &&
			target.protocol !== "https:" &&
			!(free && at.length > 0 && at.every(isThisComputer))
		)
			refuse("http", at[0] ?? "");
		const unasked = free
			? undefined
			: inside.find((a) => !place.allowed.includes(`${host}:${port} ${a}`));
		if (unasked) refuse("ask", unasked);
		return at;
	}

	/** Sends one request for `place`. A redirect is followed for a service's own site, never for a call. */
	async fetch(
		place: ServerPlace,
		who: Reach,
		url: string | URL,
		init: SendInit = {},
	): Promise<Response> {
		this.places.set(place.id, place);
		let target = new URL(url);
		const method = (init.method ?? "GET").toUpperCase();
		for (let hop = 0; ; hop++) {
			const net = await this.network();
			const { settings } = net;
			// Behind a proxy the socket opens elsewhere, so what this computer can see is checked first.
			if (settings.HTTP_PROXY || settings.HTTPS_PROXY)
				await this.check(place, who, target).catch((e) => {
					if (e instanceof Refused) throw e;
				});
			const res = await send(target, {
				...init,
				redirect: "manual",
				dispatcher: this.agentFor(place.id, who, net),
			});
			const next = res.headers.get("location");
			if (
				who === "server" ||
				method !== "GET" ||
				res.status < 300 ||
				res.status >= 400 ||
				!next ||
				hop === REDIRECTS
			)
				return asGlobal(res);
			const to = new URL(next, target);
			if (!sameSite(hostOf(to), hostOf(target))) return asGlobal(res);
			await res.body?.cancel();
			target = to;
		}
	}

	private network() {
		this.net ??= (async () => {
			const settings = (this.deps.network ?? networkSettings)() as Network;
			// The system's own list too: a company's certificate is often only there.
			const ca = new Set([
				...getCACertificates("default"),
				...getCACertificates("system"),
			]);
			const extra = settings.NODE_EXTRA_CA_CERTS;
			if (extra) ca.add(await readFile(extra, "utf8"));
			return { settings, tls: { ca: [...ca] } };
		})();
		return this.net;
	}

	private agentFor(
		id: string,
		who: Reach,
		{ settings, tls }: Awaited<ReturnType<Outbound["network"]>>,
	): Dispatcher {
		const key = `${id} ${who}`;
		const held = this.agents.get(key);
		if (held) return held;
		const dial = this.deps.dial ?? dialChecked;
		const connect: Connector = (o, cb) => {
			const target = new URL(`${o.protocol}//${o.host ?? o.hostname}`);
			if (o.port) target.port = String(o.port);
			const place = this.places.get(id) as ServerPlace;
			this.check(place, who, target).then(
				(at) =>
					dial(at, tls)(o, (e, socket) =>
						e ? cb(new NotConnected(e), null) : cb(null, socket),
					),
				(e) => cb(new NotConnected(e), null),
			);
		};
		const agent = new EnvHttpProxyAgent({
			// An empty proxy still reads the env in the agent; `*` sends everything direct.
			httpProxy: settings.HTTP_PROXY ?? "",
			httpsProxy: settings.HTTPS_PROXY ?? "",
			noProxy: settings.NO_PROXY ?? "",
			proxyTunnel: false,
			connect,
			requestTls: tls,
			proxyTls: tls,
			// A tool may work for hours before it answers.
			headersTimeout: 0,
			bodyTimeout: 0,
		});
		this.agents.set(key, agent);
		return agent;
	}

	/** Ends a removed or changed server's open connections. */
	async forget(id: string): Promise<void> {
		this.places.delete(id);
		for (const who of ["server", "service"] as const) {
			const key = `${id} ${who}`;
			const agent = this.agents.get(key);
			this.agents.delete(key);
			await agent?.destroy();
		}
	}

	async close(): Promise<void> {
		const all = [...this.agents.values()];
		this.agents.clear();
		await Promise.all(all.map((a) => a.destroy()));
	}
}

function isOwnAddress(address: string): boolean {
	const a = plain(address);
	return (
		isThisComputer(a) ||
		a === "0.0.0.0" ||
		a === "::" ||
		Object.values(networkInterfaces())
			.flat()
			.some((i) => i && plain(i.address) === a)
	);
}

/** A connector whose name lookup answers only the addresses already checked. */
function dialChecked(
	addresses: readonly string[],
	tls: { ca?: string[] },
): Connector {
	const all = addresses.map((address) => ({
		address,
		family: isIPv4(address) ? 4 : 6,
	}));
	const lookup: LookupFunction = (host, o, cb) => {
		const [first] = all;
		if (o.all) cb(null, all);
		else if (first) cb(null, first.address, first.family);
		else cb(new Error(`No address for ${host}`), "");
	};
	return buildConnector({
		...tls,
		timeout: 10_000,
		autoSelectFamily: true,
		lookup,
	});
}
