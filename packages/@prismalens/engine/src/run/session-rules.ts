// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import type { LaunchPlan } from "@prismalens/agent-host";
import { EventSourceParserStream } from "eventsource-parser/stream";
import * as clock from "../clock.js";
import { SHORT_RETRY_MS } from "./usage-limit.js";

/** The agent waits this long before it asks its provider again, and says so only on its own server. */
export interface ProviderWait {
	message: string;
	/** Its account's own limit, not a passing refusal. */
	limit: boolean;
	seconds: number;
	/** When it asks again; null when that is no date. */
	at: Date | null;
}

function waitOf(
	status: SessionStatus | undefined,
	limitReasons: readonly string[],
): ProviderWait | null {
	if (status?.type !== "retry" || typeof status.next !== "number") return null;
	const ms = status.next - Date.now();
	if (ms < SHORT_RETRY_MS) return null;
	const at = new Date(status.next);
	return {
		message: status.message || "Usage limit reached",
		limit: limitReasons.includes(status.action?.reason ?? ""),
		seconds: Math.ceil(ms / 1000),
		at: Number.isNaN(at.getTime()) ? null : at,
	};
}

interface SessionStatus {
	type?: string;
	message?: string;
	action?: { reason?: string };
	/** When it tries again, in epoch milliseconds. */
	next?: number;
}

/** A loopback port free now, and a password for the agent's own server on it. */
export async function permissionServer(): Promise<{
	port: number;
	password: string;
}> {
	const port = await new Promise<number>((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const address = probe.address();
			probe.close(() =>
				typeof address === "object" && address
					? resolve(address.port)
					: reject(new Error("no free port")),
			);
		});
	});
	return { port, password: randomBytes(24).toString("hex") };
}

const stopped = () =>
	new Error("the run stopped before the agent's event stream answered");

/**
 * Sets a level's rules on a session, and on each sub-agent session the agent starts under it.
 * A sub-agent session holds only its parent's denies until its rules land, so it can do less, never more.
 */
export class SessionRules {
	private readonly sessions = new Set<string>();
	private readonly stop = new AbortController();
	private following = false;
	private main: string | null = null;

	constructor(
		private readonly plan: NonNullable<LaunchPlan["sessionRules"]>,
		private readonly cwd: string,
		private readonly onError: (error: Error) => void,
		run?: AbortSignal,
		/** The run's own session sits out a provider wait too long to leave unsaid. */
		private readonly onWait?: (wait: ProviderWait) => void,
	) {
		run?.addEventListener("abort", () => this.close(), { once: true });
	}

	private get headers(): Record<string, string> {
		const basic = Buffer.from(
			`${this.plan.username}:${this.plan.password}`,
		).toString("base64");
		return {
			authorization: `Basic ${basic}`,
			"content-type": "application/json",
		};
	}

	/**
	 * Throws unless the session's rules end with the ones sent. OpenCode appends to what a reopened
	 * session held; it applies the last match, and each level's rules open with a catch-all.
	 */
	async set(sessionId: string): Promise<void> {
		this.main ??= sessionId;
		this.sessions.add(sessionId);
		const res = await fetch(
			`${this.plan.url}/session/${encodeURIComponent(sessionId)}`,
			{
				method: "PATCH",
				headers: this.headers,
				body: JSON.stringify({ permission: this.plan.rules }),
				signal: AbortSignal.any([
					this.stop.signal,
					AbortSignal.timeout(10_000),
				]),
			},
		);
		const body = (await res.json().catch(() => null)) as {
			permission?: unknown;
		} | null;
		const held = Array.isArray(body?.permission) ? body.permission : [];
		if (
			!res.ok ||
			JSON.stringify(held.slice(-this.plan.rules.length)) !==
				JSON.stringify(this.plan.rules)
		)
			throw new Error(
				`the agent did not take the permission level's rules (HTTP ${res.status})`,
			);
	}

	/** Listens for sub-agent sessions; the stream opens before the first prompt so none is missed. */
	async follow(): Promise<void> {
		if (this.following) return;
		this.following = true;
		if (this.stop.signal.aborted) throw stopped();
		const connect = new AbortController();
		const timer = clock.setTimeout(() => connect.abort(), 10_000);
		const res = await fetch(
			`${this.plan.url}/event?directory=${encodeURIComponent(this.cwd)}`,
			{
				headers: this.headers,
				signal: AbortSignal.any([this.stop.signal, connect.signal]),
			},
		)
			.catch((error: Error) => {
				if (this.stop.signal.aborted) throw stopped();
				throw connect.signal.aborted
					? new Error("the agent's event stream did not answer in 10s")
					: error;
			})
			.finally(() => clock.clearTimeout(timer));
		if (!res.ok || !res.body)
			throw new Error(`the agent's event stream refused (HTTP ${res.status})`);
		void this.read(res.body);
	}

	private async read(body: ReadableStream<Uint8Array>): Promise<void> {
		try {
			const events = body
				.pipeThrough(
					new TextDecoderStream() as TransformStream<Uint8Array, string>,
				)
				.pipeThrough(new EventSourceParserStream());
			for await (const { data } of events) {
				const event = JSON.parse(data) as {
					type?: string;
					properties?: {
						info?: { id?: string; parentID?: string };
						sessionID?: string;
						status?: SessionStatus;
					};
				};
				if (
					event.type === "session.status" &&
					event.properties?.sessionID === this.main
				) {
					const wait = waitOf(event.properties?.status, this.plan.limitReasons);
					if (wait) this.onWait?.(wait);
				}
				const info = event.properties?.info;
				if (
					event.type === "session.created" &&
					info?.id &&
					info.parentID &&
					this.sessions.has(info.parentID)
				)
					this.set(info.id).catch((e: Error) => this.onError(e));
			}
			if (!this.stop.signal.aborted)
				this.onError(
					new Error(
						"the agent's event stream ended, so sub-agent sessions would not get the level's rules",
					),
				);
		} catch (error) {
			if (!this.stop.signal.aborted) this.onError(error as Error);
		}
	}

	/** The first failure ends the run: a sub-agent without its rules is never left running. */
	close(): void {
		this.stop.abort();
	}
}
