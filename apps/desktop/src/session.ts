// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The window's own session. Being on the host grants nothing,
 * so the launcher pairs like any browser: it keeps the device token of an
 * earlier run while that still holds the operator's scopes, or runs
 * `pl pair --operator` as its child, reads the link off the child's stdout
 * (never argv or the environment), and redeems it. The same path serves a
 * backend the launcher spawned and one it attached to.
 */

import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import { SERVER_API_VERSION } from "prismalens/host/config";

const ACCESS_SCOPE = "admin:access";
/** What the device list calls this window. */
export const DEVICE_NAME = "Desktop app";

/** The token in the first `/pair#<token>` link `pl pair` printed. */
export function parsePairingToken(stdout: string): string | null {
	return stdout.match(/\/pair#([A-Za-z0-9_-]+)/)?.[1] ?? null;
}

/** The device token a redeem answer set under `cookieName`, from its `Set-Cookie` headers. */
export function deviceTokenFrom(
	setCookie: string[],
	cookieName: string,
): string | null {
	const prefix = `${cookieName}=`;
	const cookie = setCookie.find((c) => c.startsWith(prefix));
	if (!cookie) return null;
	const value = cookie.slice(prefix.length).split(";")[0] ?? "";
	return value ? decodeURIComponent(value) : null;
}

/** A server older than this app: 0.5 or earlier, whose wire this app no longer speaks. */
export class OlderServerError extends Error {
	constructor(
		readonly baseUrl: string,
		readonly version: string | null,
	) {
		super(
			`${baseUrl} runs PrismaLens ${version ?? "older than 0.6"}, which this app doesn't connect to`,
		);
		this.name = "OlderServerError";
	}
}

/** A server newer than this app. */
export class NewerServerError extends Error {
	constructor(
		readonly baseUrl: string,
		readonly version: string,
	) {
		super(
			`${baseUrl} runs PrismaLens ${version}, which is newer than this app`,
		);
		this.name = "NewerServerError";
	}
}

/** Which instance answers at `baseUrl`, refused unless it speaks this app's API version. */
export async function fetchInstanceId(
	baseUrl: string,
	fetchImpl: typeof fetch = fetch,
): Promise<string> {
	const res = await fetchImpl(`${baseUrl}/api/instance`);
	if (res.status === 404) throw new OlderServerError(baseUrl, null);
	if (!res.ok)
		throw new Error(`${baseUrl}/api/instance answered ${res.status}`);
	const body = (await res.json()) as {
		instanceId?: unknown;
		version?: unknown;
		apiVersion?: unknown;
	};
	const version = typeof body.version === "string" ? body.version : null;
	const api = typeof body.apiVersion === "number" ? body.apiVersion : 0;
	if (api < SERVER_API_VERSION) throw new OlderServerError(baseUrl, version);
	if (api > SERVER_API_VERSION)
		throw new NewerServerError(baseUrl, version ?? "unknown");
	if (typeof body.instanceId !== "string" || !body.instanceId) {
		throw new Error(`${baseUrl}/api/instance named no instance`);
	}
	return body.instanceId;
}

/**
 * The stored tokens worth sending to `instanceId`, in order. A token is only
 * sent where the recorded id matches (accident prevention, the id is public).
 */
export function storedCandidates(input: {
	instanceId: string;
	expectedId: string | null;
	stored: string | null;
}): string[] {
	if (input.expectedId !== input.instanceId) return [];
	return input.stored ? [input.stored] : [];
}

/** A stored key matches only the device it was issued for, so a replacement device gets none. */
export function storedKeyFor(input: {
	fresh: string | undefined;
	stored: string | undefined;
	token: string;
	storedToken: string | undefined;
}): string | undefined {
	if (input.fresh) return input.fresh;
	return input.token === input.storedToken ? input.stored : undefined;
}

export interface SessionDeps {
	baseUrl: string;
	/** The per-instance cookie name the backend sets, `deviceCookieName(instanceId)`. */
	cookieName: string;
	/** Stored tokens that passed the identity check, tried in order. */
	candidates: string[];
	/** Runs `pl pair --operator` on the workspace and returns its stdout. */
	pairOperator: () => Promise<string>;
	fetchImpl?: typeof fetch;
	/** The terminal key a fresh local redeem answers with (#931). */
	onTerminalKey?: (key: string) => void;
	/** The key this device sends with every request that changes something. */
	onDeviceKey?: (key: string) => void;
}

/** A device token that holds the operator's scopes: a stored one, or a fresh one. */
export async function operatorToken(deps: SessionDeps): Promise<string> {
	const fetchImpl = deps.fetchImpl ?? fetch;
	for (const token of deps.candidates) {
		if (await hasOperatorScope(deps, token)) return token;
	}
	const link = parsePairingToken(await deps.pairOperator());
	if (!link) throw new Error("`pl pair --operator` printed no link");
	const res = await fetchImpl(`${deps.baseUrl}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: deps.baseUrl },
		body: JSON.stringify({ token: link, name: DEVICE_NAME }),
	});
	const token = deviceTokenFrom(res.headers.getSetCookie(), deps.cookieName);
	if (!res.ok || !token) {
		throw new Error(`Pairing the window failed: ${res.status}`);
	}
	const body = (await res.json().catch(() => ({}))) as {
		terminalKey?: unknown;
		deviceKey?: unknown;
	};
	if (typeof body.deviceKey === "string") deps.onDeviceKey?.(body.deviceKey);
	if (typeof body.terminalKey === "string")
		deps.onTerminalKey?.(body.terminalKey);
	return token;
}

/** The headers of a main-process request that changes something. */
export function actingHeaders(
	token: string,
	key: string | undefined,
): Record<string, string> {
	return {
		authorization: `Bearer ${token}`,
		...(key ? { [DEVICE_KEY_HEADER]: key } : {}),
	};
}

/** A window paired by an older version asks for its device key; null once the server gives it no more. */
export async function askDeviceKey(deps: {
	baseUrl: string;
	token: string;
	fetchImpl?: typeof fetch;
}): Promise<string | null> {
	try {
		const res = await (deps.fetchImpl ?? fetch)(
			`${deps.baseUrl}/api/pairing/key`,
			{
				method: "POST",
				headers: {
					origin: deps.baseUrl,
					authorization: `Bearer ${deps.token}`,
				},
			},
		);
		if (!res.ok) return null;
		const body = (await res.json()) as { deviceKey?: unknown };
		return typeof body.deviceKey === "string" ? body.deviceKey : null;
	} catch {
		return null;
	}
}

export interface ClaimedKeys {
	key: string;
	deviceKey: string;
}

/**
 * A window whose stored session predates the terminal, or lost its key, spends
 * a fresh operator link on the key instead of pairing a second device (#931).
 * Null when refused; the terminal panel then says why.
 */
export async function claimTerminalKey(deps: {
	baseUrl: string;
	token: string;
	pairOperator: () => Promise<string>;
	fetchImpl?: typeof fetch;
}): Promise<ClaimedKeys | null> {
	const fetchImpl = deps.fetchImpl ?? fetch;
	try {
		const link = parsePairingToken(await deps.pairOperator());
		if (!link) return null;
		const res = await fetchImpl(`${deps.baseUrl}/api/terminal/key`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: deps.baseUrl,
				authorization: `Bearer ${deps.token}`,
			},
			body: JSON.stringify({ token: link }),
		});
		if (!res.ok) return null;
		const { key, deviceKey } = (await res.json()) as Record<string, unknown>;
		return typeof key === "string" && typeof deviceKey === "string"
			? { key, deviceKey }
			: null;
	} catch {
		return null;
	}
}

/** A refused claim spent an operator link; the same instance is not asked again for this long. */
const CLAIM_REFUSAL_COOLDOWN_MS = 10 * 60_000;

/**
 * The claim off the boot path: the window never waits on `pl pair --operator`
 * (30 s) or a refusal. A key that lands after the session changed is dropped.
 */
export async function claimTerminalKeyInBackground(deps: {
	instanceId: string;
	baseUrl: string;
	token: string;
	pairOperator: () => Promise<string>;
	refusedAt: Map<string, number>;
	isCurrent: () => boolean;
	onKeys: (keys: ClaimedKeys) => void;
	now?: () => number;
	fetchImpl?: typeof fetch;
}): Promise<void> {
	const now = (deps.now ?? Date.now)();
	const refused = deps.refusedAt.get(deps.instanceId);
	if (refused !== undefined && now - refused < CLAIM_REFUSAL_COOLDOWN_MS)
		return;
	const keys = await claimTerminalKey(deps);
	if (keys === null) {
		deps.refusedAt.set(deps.instanceId, now);
		return;
	}
	if (deps.isCurrent()) deps.onKeys(keys);
}

/** Whether `token` holds the operator's scopes on `deps.baseUrl`. */
export async function hasOperatorScope(
	deps: Pick<SessionDeps, "baseUrl" | "fetchImpl">,
	token: string,
): Promise<boolean> {
	const fetchImpl = deps.fetchImpl ?? fetch;
	try {
		const res = await fetchImpl(`${deps.baseUrl}/api/operator/whoami`, {
			headers: { authorization: `Bearer ${token}` },
		});
		if (!res.ok) return false;
		const body = (await res.json()) as { scopes?: string[] };
		return body.scopes?.includes(ACCESS_SCOPE) ?? false;
	} catch {
		return false;
	}
}
