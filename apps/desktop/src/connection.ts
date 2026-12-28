// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Connect to a server: the one way the app uses a PrismaLens that isn't its own, wherever it
 * runs (a WSL distro, a VM, another computer). A `pl pair --operator` link carries both the
 * address and the credential. Pure, so the copy and the checks are testable without Electron.
 */

import { SERVER_API_VERSION } from "prismalens/host/config";

export interface Dialog {
	title: "PrismaLens";
	message: string;
	detail: string;
	buttons: string[];
}

const dialog = (message: string, detail: string, buttons = ["OK"]): Dialog => ({
	title: "PrismaLens",
	message,
	detail,
	buttons,
});

const LINK = /^(https?:\/\/[^/\s#?]+)\/pair#([A-Za-z0-9_-]+)$/;

/** The origin, one-time token and canonical text of a pairing link, or null for anything else. */
export function parseConnectLink(
	text: string,
): { origin: string; token: string; link: string } | null {
	const m = LINK.exec(text.trim());
	if (!m?.[1] || !m[2]) return null;
	try {
		const url = new URL(m[1]);
		if (url.pathname !== "/" || url.username || url.password) return null;
		return {
			origin: url.origin,
			token: m[2],
			link: `${url.origin}/pair#${m[2]}`,
		};
	} catch {
		return null;
	}
}

export type ServerCheck =
	| { kind: "ok"; instanceId: string; version: string }
	| { kind: "unreachable" }
	| { kind: "older"; version: string | null }
	| { kind: "newer"; version: string }
	| { kind: "self" };

/** What answers at `origin`, read from its public `/api/instance` before any credential is sent. */
export async function checkServer(
	origin: string,
	deps: {
		fetch?: typeof fetch;
		ownInstanceId?: string | null;
		timeoutMs?: number;
	} = {},
): Promise<ServerCheck> {
	const fetchImpl = deps.fetch ?? fetch;
	let res: Response;
	try {
		res = await fetchImpl(`${origin}/api/instance`, {
			signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
		});
	} catch {
		return { kind: "unreachable" };
	}
	if (res.status === 404) return { kind: "older", version: null };
	if (!res.ok) return { kind: "unreachable" };
	let body: { instanceId?: unknown; version?: unknown; apiVersion?: unknown };
	try {
		body = (await res.json()) as typeof body;
	} catch {
		return { kind: "unreachable" };
	}
	if (!body || typeof body !== "object") return { kind: "unreachable" };
	const version = typeof body.version === "string" ? body.version : null;
	const api = typeof body.apiVersion === "number" ? body.apiVersion : 0;
	if (api < SERVER_API_VERSION) return { kind: "older", version };
	if (api > SERVER_API_VERSION)
		return { kind: "newer", version: version ?? "unknown" };
	if (typeof body.instanceId !== "string" || !body.instanceId)
		return { kind: "unreachable" };
	if (deps.ownInstanceId && body.instanceId === deps.ownInstanceId)
		return { kind: "self" };
	return { kind: "ok", instanceId: body.instanceId, version: version ?? "" };
}

export const copyLinkDialog = (): Dialog =>
	dialog(
		"Copy a pairing link first",
		"Where PrismaLens runs (a WSL distro, a VM or another computer), run `pl pair --operator` and copy the link it prints. Then choose Connect to a server… again. For another computer, add --tailscale or --address so the link carries an address this computer can reach.",
	);

export const confirmConnectDialog = (host: string): Dialog =>
	dialog(
		`Connect to ${host}?`,
		"PrismaLens restarts and uses the server there. This computer's own server stays off until you choose Disconnect.",
		["Connect", "Cancel"],
	);

export const unreachableDialog = (host: string): Dialog =>
	dialog(
		`Nothing answered at ${host}`,
		"Check that `pl up` is running there. Another computer also needs `pl up --tailscale-serve` or `--lan` so it can be reached.",
	);

export const olderServerDialog = (
	host: string,
	version: string | null,
): Dialog =>
	dialog(
		`${host} runs PrismaLens ${version ?? "older than 0.6"}, which this app doesn't connect to`,
		"Nothing was changed. There, install PrismaLens 0.6, run `pl reset --set-aside`, start `pl up`, then copy a new link.",
	);

export const newerServerDialog = (host: string, version: string): Dialog =>
	dialog(
		`${host} runs PrismaLens ${version}, which is newer than this app`,
		"Update this app with Check for Updates…, then connect again.",
	);

export const noOperatorScopeDialog = (): Dialog =>
	dialog(
		"That link can't manage this server",
		"Copy a link from `pl pair --operator` instead. A plain `pl pair` link is for phones and browsers; remove the device it just added in that server's Settings.",
	);

export const ownServerDialog = (): Dialog =>
	dialog(
		"That link is for this computer's own server",
		"The app already uses it. To use another server, copy a link printed there.",
	);

/** The sign-in a connected server no longer accepts: D7's third reason. */
export const SIGN_IN_REFUSED =
	"This app's sign-in there is no longer accepted. There, run `pl pair --operator` and copy the link, then Retry.";

/** A Connect to a server… that failed after its checks: this app saved nothing, though the server may have redeemed the link. */
export const connectFailedDialog = (host: string, reason: string): Dialog =>
	dialog(
		`Can't connect to ${host}`,
		`${reason} This app saved nothing, but the link may be used up: there, run \`pl pair --operator\` for a new one, and if that server now lists a new device, remove it in its Settings → Devices.`,
	);

export const cantConnectDialog = (host: string, reason: string): Dialog =>
	dialog(`Can't connect to ${host}`, reason, ["Retry", "Disconnect", "Quit"]);

/** The stored connection's origin, or null when there is none or it can't be read. */
export function parseConnectionFile(raw: string | null): string | null {
	if (!raw) return null;
	try {
		const url = (JSON.parse(raw) as { url?: unknown }).url;
		if (typeof url !== "string") return null;
		const parsed = new URL(url);
		return /^https?:$/.test(parsed.protocol) ? parsed.origin : null;
	} catch {
		return null;
	}
}
