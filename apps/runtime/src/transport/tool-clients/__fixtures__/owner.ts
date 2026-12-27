// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The whole app with outside apps on: the owner answers over its routes, apps call its ports. */
// First, and bare so it stays first: it names the workspace before anything reads the config.
import "../../../../test/scenarios/support/scenario-app.js";
import type {
	SignInView,
	ToolClientList,
	ToolClientRequest,
} from "@prismalens/wire";
import { z } from "zod";
import { ScenarioApp } from "../../../../test/scenarios/support/scenario-app.js";
import {
	createPairingLink,
	prismaPairingStore,
} from "../../../host/auth/index.js";
import {
	defineHarnessTool,
	type HarnessTool,
} from "../../../integrations/harness/index.js";
import { prisma as database } from "../../../store/index.js";
import type { ThreadCaller } from "../../../threads/tools/caller.js";
import type { ToolClientAction, ToolClientTarget } from "../grant.js";
import { OutsideAppsService } from "../outside-apps.service.js";
import {
	type ToolClientLimits,
	ToolClientsService,
} from "../tool-clients.service.js";
import {
	advance,
	Browser,
	connectDatabase,
	exchange,
	freePair,
	freeze,
	HTTPS_ORIGIN,
	https,
	LIMITS,
	local,
	mcp,
	openSignIn,
	prisma,
	type Reply,
	type Running,
	register,
	type Side,
	send,
	storePorts,
	storeSwitch,
} from "./outside-apps.js";

export const pl = new ScenarioApp();

export let ports: { local: number; https: number };
export let app: Running;
export let here: Side;
export let there: Side;
/** A paired device with owner access, and one without it. */
export let owner = "";
export let operator = "";

function resolve<T>(token: unknown): T {
	const found = pl.resolve<T>(token);
	if (!found) throw new Error("the app does not provide it");
	return found;
}

export async function pair(scopes: readonly string[]): Promise<string> {
	const link = await createPairingLink(prismaPairingStore(await pl.prisma()), {
		label: "test",
		scopes,
	});
	const res = await fetch(`${pl.url}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: pl.url },
		body: JSON.stringify({ token: link.token, name: "test" }),
	});
	const cookie = res.headers
		.getSetCookie()
		.find((c) => c.startsWith("prismalens.device."));
	if (!cookie) throw new Error(`pairing failed: ${res.status}`);
	return cookie.split(";")[0] as string;
}

/** Points the sides at the app as it stands: after each boot. */
export async function attach(): Promise<void> {
	const port = Number(new URL(pl.url).port);
	app = {
		service: resolve<OutsideAppsService>(OutsideAppsService),
		clients: resolve<ToolClientsService>(ToolClientsService),
		pagePort: port,
		pageOrigin: `http://localhost:${port}`,
	} as Running;
	here = local(app, ports);
	there = https(app, ports);
}

export async function bootOwnerApp(): Promise<void> {
	await connectDatabase();
	ports = await freePair();
	await storePorts(ports);
	await storeSwitch(true);
	await pl.boot({ pauseDispatch: true });
	await attach();
	const { DEVICE_SCOPES, OPERATOR_SCOPES } = await import(
		"../../../host/auth/index.js"
	);
	owner = await pair(OPERATOR_SCOPES);
	operator = await pair(DEVICE_SCOPES);
	await app.service.open(HTTPS_ORIGIN);
	freeze();
}

export async function closeOwnerApp(): Promise<void> {
	added.splice(0);
	await prisma.$disconnect();
	await pl.dispose();
}

/** No app, request or record; the minute limits of the test before are over. */
export async function clean(): Promise<void> {
	await database.toolClientRecord.deleteMany({});
	await prisma.toolClientEvent.deleteMany({});
	await prisma.toolClient.deleteMany({});
	added.splice(0);
	advance(10 * 60_000);
}

export interface Answer<T = unknown> {
	status: number;
	body: T;
}

/** A route of the app, as the device whose cookie is given (the owner's unless said). */
export async function api<T = Record<string, unknown>>(
	method: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = { cookie: owner },
): Promise<Answer<T>> {
	const reply: Reply = await send(app.pagePort, `/api${path}`, {
		method,
		headers: {
			origin: app.pageOrigin,
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	return {
		status: reply.status,
		body: (reply.text ? JSON.parse(reply.text) : null) as T,
	};
}

export const list = async () =>
	(await api<ToolClientList>("GET", "/tool-clients")).body;

export const allowRoute = (
	id: string,
	limits: ToolClientLimits = LIMITS,
	code?: string,
) =>
	api<ToolClientRequest & { code?: string; data?: unknown }>(
		"POST",
		`/tool-clients/requests/${id}/allow`,
		{ limits, ...(code === undefined ? {} : { code }) },
	);

export const refuseRoute = (id: string) =>
	api("POST", `/tool-clients/requests/${id}/refuse`, {});

export const disconnect = (id: string) =>
	api("POST", `/tool-clients/apps/${id}/disconnect`, { stopRunning: false });

/** The switch in Settings, Previews, as the owner's page moves it. */
export const turn = (on: boolean) =>
	api<{ id: string; on: boolean; problem: string | null }[]>(
		"PUT",
		"/previews/connected-apps",
		{ on },
	);

/** What the sign-in page is told; `device` is the paired cookie the browser also holds, if any. */
export async function view(
	side: Side,
	id: string,
	browser: Browser,
	device: string | null = null,
	extra = "",
): Promise<SignInView> {
	const cookie = [device, extra].filter(Boolean).join("; ");
	const reply = await browser.get(
		side,
		`/api/tool-clients/sign-in/${side.address}/${id}`,
		cookie ? { cookie } : {},
	);
	if (reply.status !== 200)
		throw new Error(`signIn answered ${reply.status}: ${reply.text}`);
	return JSON.parse(reply.text) as SignInView;
}

export interface Request {
	side: Side;
	id: string;
	clientId: string;
	browser: Browser;
	verifier: string;
}

/** An app sends a browser to sign in. */
export async function ask(
	side: Side,
	opts: { clientId?: string; browser?: Browser; name?: string } = {},
): Promise<Request> {
	const clientId = opts.clientId ?? (await register(side, opts.name));
	const browser = opts.browser ?? new Browser();
	const opened = await openSignIn(side, browser, clientId);
	if (!opened.uid)
		throw new Error(`no request: ${opened.status} ${opened.location}`);
	return {
		side,
		id: opened.uid,
		clientId,
		browser,
		verifier: opened.verifier,
	};
}

/** The owner's own browser opens it and allows it. */
export async function allowOwn(
	r: Request,
	limits: ToolClientLimits = LIMITS,
): Promise<void> {
	await view(r.side, r.id, r.browser, owner);
	const answer = await allowRoute(r.id, limits);
	if (answer.status !== 200)
		throw new Error(
			`allow answered ${answer.status}: ${JSON.stringify(answer.body)}`,
		);
}

export async function continueTo(r: Request): Promise<string> {
	const page = await view(r.side, r.id, r.browser, owner);
	if (page.view !== "continue") throw new Error(`the page shows ${page.view}`);
	return page.continueTo;
}

/** Follows `continueTo`: where the browser ends up at the app. */
export async function goOn(r: Request): Promise<URL | null> {
	const done = await r.browser.get(r.side, await continueTo(r));
	return done.headers.location ? new URL(done.headers.location) : null;
}

export async function codeOfRequest(r: Request): Promise<string> {
	const code = (await goOn(r))?.searchParams.get("code");
	if (!code) throw new Error("no code");
	return code;
}

export const exchangeCode = (r: Request, code: string) =>
	exchange(r.side, {
		clientId: r.clientId,
		code,
		verifier: r.verifier,
		browser: r.browser,
	});

/** A connected app: asked, allowed by the owner and collected. */
export async function connected(
	side: Side,
	opts: { limits?: ToolClientLimits; name?: string } = {},
) {
	const r = await ask(side, { name: opts.name });
	await allowOwn(r, opts.limits ?? LIMITS);
	const reply = await exchangeCode(r, await codeOfRequest(r));
	if (reply.status !== 200) throw new Error(`token: ${reply.text}`);
	const rowId = await app.service.signIn(side.address)?.clientOf(r.clientId);
	if (!rowId) throw new Error("the app has no row");
	return {
		...r,
		rowId,
		access: reply.json.access_token as string,
		refresh: reply.json.refresh_token as string,
	};
}

export const grants = () =>
	database.toolClientRecord.count({ where: { kind: "Grant" } });

export const toolCall = (side: Side, token: string, name: string) =>
	mcp(
		side,
		token,
		{},
		JSON.stringify({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name, arguments: {} },
		}),
	);

export function deferred<T>() {
	let give!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		give = done;
	});
	return { promise, give };
}

/** What a tool of a test knows of the call it answers. */
export interface AddedCall {
	signal: AbortSignal;
	/** Throws the refusal's code unless the app may do the tool's action there now. */
	check(target: ToolClientTarget | null, threadId?: string): Promise<void>;
}

const added: ((caller: ThreadCaller) => HarnessTool)[] = [];

/** A tool of the test's own, served in place of the thread tools; `run` answers what it is given. */
export function addTool(
	name: string,
	action: ToolClientAction,
	run: (call: AddedCall) => Promise<object>,
): void {
	added.push((caller) =>
		defineHarnessTool({
			name,
			title: name,
			description: name,
			group: "record",
			effect: "record",
			serves: { subjects: [] },
			input: z.object({}),
			run: async (_input, { signal }) => ({
				value: await run({
					signal,
					check: async (target, threadId) => {
						const refused = await caller.check(action, target, threadId);
						if (refused)
							throw Object.assign(new Error("refused"), {
								code: refused.failure.error,
							});
					},
				}),
			}),
		}),
	);
	app.service.tools = (caller) => added.map((make) => make(caller));
}
