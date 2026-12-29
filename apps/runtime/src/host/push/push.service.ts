// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Phone push (#859). State changes write a push_outbox row in their own
 * transaction; this sends what is owed, at boot and on a short tick, so a
 * restart between the change and the send loses nothing.
 */

import { randomUUID } from "node:crypto";
import { Agent } from "node:https";
import {
	ATTENTION_PREFS_KEY,
	DEFAULT_NOTIFY_PREFS,
	LIVE_WORKFLOW_STATUSES,
	NotifyPrefsSchema,
	noticeGroups,
	type PushHealth,
	type PushKind,
	type PushPayload,
	THREAD_NOTICES,
} from "@prismalens/wire";
import * as webpush from "web-push";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import * as clock from "../clock.js";
import { getOrCreateVapidKeys } from "../config/index.js";
import { every, inOrder, once, ServiceScope } from "../lifetime.js";
import { Logger } from "../logger/index.js";
import { askLinkState } from "./ask-state.js";

// Apple's push service refuses a VAPID subject that is not mailto: or https:.
const VAPID_SUBJECT = "https://prismalens.io";
const TICK_MS = 5_000;
/** For the whole answer: web-push's own `timeout` only counts silence, and a stop waits for the send. */
const SEND_TIMEOUT_MS = 10_000;
const KEEP_DELIVERED_MS = 7 * 24 * 60 * 60 * 1000;
/** A row is retried when a push service answers with an error that is not an expiry: tries, each at least this old. */
const RETRY_AFTER_MS = [0, 5_000, 30_000, 120_000, 600_000];

interface Subscription {
	id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	createdAt: Date;
	lastDeliveryAt: Date | null;
	lastError: string | null;
	expiredAt: Date | null;
}

export class PushNotFoundError extends Error {}

export function pushHealth(sub: Subscription): PushHealth {
	return {
		state: sub.expiredAt ? "expired" : sub.lastError ? "failing" : "active",
		since: sub.createdAt.toISOString(),
		lastDeliveryAt: sub.lastDeliveryAt?.toISOString() ?? null,
		lastError: sub.lastError,
	};
}

export class PushService {
	private readonly logger = new Logger(PushService.name);
	private keys: { publicKey: string; privateKey: string } | null = null;
	private readonly scope = new ServiceScope();

	constructor(private readonly prisma: PrismaService) {}

	get publicKey(): string {
		return this.vapid().publicKey;
	}

	private vapid() {
		this.keys ??= getOrCreateVapidKeys(() => webpush.generateVAPIDKeys());
		return this.keys;
	}

	readonly lifetime = inOrder(
		once(() =>
			this.flush().catch((error: unknown) =>
				this.logger.warn(`Boot push reconciliation failed: ${String(error)}`),
			),
		),
		every(
			TICK_MS,
			(stopping) => this.flush(stopping),
			(error) => this.logger.warn(`Push send failed: ${String(error)}`),
		),
	);

	onApplicationBootstrap(): Promise<void> {
		return this.scope.start(this.lifetime);
	}

	/** The database closes in the next phase, so a pass in flight ends first. */
	beforeApplicationShutdown(): Promise<void> {
		return this.scope.stop();
	}

	/** Send every undelivered row once to every live subscription; resolves to the rows settled. */
	async flush(stopping?: AbortSignal): Promise<number> {
		const rows = await this.prisma.pushOutbox.findMany({
			where: { deliveredAt: null },
			orderBy: { createdAt: "asc" },
			take: 100,
		});
		const age = clock.now();
		const due = rows.filter(
			(r) =>
				age - r.createdAt.getTime() >=
				(RETRY_AFTER_MS[r.attempts] ?? RETRY_AFTER_MS.length - 1),
		);
		if (due.length === 0) return 0;
		const stored = await this.prisma.setting.findUnique({
			where: { key: ATTENTION_PREFS_KEY },
		});
		let prefs = DEFAULT_NOTIFY_PREFS;
		if (stored) {
			try {
				prefs = NotifyPrefsSchema.parse(JSON.parse(stored.value));
			} catch {
				return 0;
			}
		}
		const enabled = noticeGroups(prefs).threads !== "off";
		const subs = await this.prisma.pushSubscription.findMany({
			where: { expiredAt: null, device: { revokedAt: null } },
		});
		const gone = new Set<string>();
		let settled = 0;
		for (const row of due) {
			if (stopping?.aborted) return settled;
			const payload: PushPayload = {
				id: row.id,
				kind: row.kind as PushKind,
				threadId: row.threadId,
				...(row.askId ? { askId: row.askId } : {}),
			};
			let retry = false;
			const choice = row.kind === "run_failed" ? "failed" : "needsYou";
			for (const sub of enabled && prefs.events[choice] ? subs : []) {
				if (gone.has(sub.id)) continue;
				const after = await this.deliver(sub, payload);
				if (after.expiredAt) gone.add(sub.id);
				else if (after.lastError) retry = true;
			}
			const settle = !retry || row.attempts + 1 >= RETRY_AFTER_MS.length;
			// A row deleted with its thread while it was sent has nothing left to record.
			const { count } = await this.prisma.pushOutbox.updateMany({
				where: { id: row.id },
				data: {
					attempts: { increment: 1 },
					...(settle ? { deliveredAt: clock.date() } : {}),
				},
			});
			if (settle && count > 0) settled++;
		}
		await this.prisma.pushOutbox.deleteMany({
			where: { deliveredAt: { lt: new Date(clock.now() - KEEP_DELIVERED_MS) } },
		});
		return settled;
	}

	private async deliver(
		sub: Subscription,
		payload: PushPayload,
	): Promise<Subscription> {
		const { publicKey, privateKey } = this.vapid();
		const agent = new Agent();
		let deadline: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				webpush.sendNotification(
					{
						endpoint: sub.endpoint,
						keys: { p256dh: sub.p256dh, auth: sub.auth },
					},
					JSON.stringify(payload),
					{
						vapidDetails: { subject: VAPID_SUBJECT, publicKey, privateKey },
						TTL: 24 * 60 * 60,
						urgency: "high",
						agent,
					},
				),
				new Promise<never>((_, late) => {
					deadline = clock.setTimeout(
						() =>
							late(
								new Error(
									`The push service did not answer in ${SEND_TIMEOUT_MS / 1000} seconds`,
								),
							),
						SEND_TIMEOUT_MS,
					);
				}),
			]);
			return this.prisma.pushSubscription.update({
				where: { id: sub.id },
				data: { lastDeliveryAt: clock.date(), lastError: null },
			});
		} catch (error) {
			const status =
				error instanceof webpush.WebPushError ? error.statusCode : null;
			const expired = status === 404 || status === 410;
			return this.prisma.pushSubscription.update({
				where: { id: sub.id },
				data: {
					lastError: status
						? `The push service answered ${status}`
						: error instanceof Error
							? error.message
							: String(error),
					...(expired ? { expiredAt: clock.date() } : {}),
				},
			});
		} finally {
			clock.clearTimeout(deadline);
			// Ends a request that is past the deadline.
			agent.destroy();
		}
	}

	async subscribe(
		deviceId: string,
		input: { endpoint: string; keys: { p256dh: string; auth: string } },
	): Promise<PushHealth> {
		const data = {
			endpoint: input.endpoint,
			p256dh: input.keys.p256dh,
			auth: input.keys.auth,
			lastError: null,
			expiredAt: null,
		};
		const sub = await this.prisma.pushSubscription.upsert({
			where: { deviceId },
			create: { deviceId, ...data },
			update: { ...data, createdAt: clock.date() },
		});
		return pushHealth(sub);
	}

	async unsubscribe(deviceId: string): Promise<boolean> {
		const { count } = await this.prisma.pushSubscription.deleteMany({
			where: { deviceId },
		});
		return count > 0;
	}

	async sendTest(deviceId: string): Promise<PushHealth> {
		const sub = await this.prisma.pushSubscription.findUnique({
			where: { deviceId },
		});
		if (!sub)
			throw new PushNotFoundError("This device has not turned push on.");
		return pushHealth(
			await this.deliver(sub, { id: randomUUID(), kind: "test" }),
		);
	}

	/** The words for a push, fetched by the device so the push service never carries them. */
	async notification(
		id: string,
	): Promise<{ title: string; body: string; url: string }> {
		const row = await this.prisma.pushOutbox.findUnique({ where: { id } });
		if (!row) throw new PushNotFoundError("No such notification.");
		const run = await this.prisma.thread.findUnique({
			where: { id: row.threadId },
			select: { id: true, archivedAt: true },
		});
		const url =
			!run || run.archivedAt
				? "/"
				: `/threads/${run.id}${row.askId ? `?ask=${encodeURIComponent(row.askId)}` : ""}`;
		const body =
			row.kind === "ask_refused"
				? "A thread needs approval."
				: row.kind === "ask_waiting"
					? THREAD_NOTICES.needs_you.body
					: THREAD_NOTICES.failed.body;
		return { title: "PrismaLens", body, url };
	}

	async askState(threadId: string, askId: string) {
		const run = await this.prisma.thread.findUnique({
			where: { id: threadId },
			select: { status: true },
		});
		if (!run) throw new PushNotFoundError("No such run.");
		const rows = await this.prisma.threadEvent.findMany({
			where: {
				foldedBy: null,
				threadId,
				event: { contains: `"askId":${JSON.stringify(askId)}` },
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		});
		const events = rows.flatMap((r) => {
			try {
				return [JSON.parse(r.event) as { kind: string }];
			} catch {
				return [];
			}
		});
		const live = (LIVE_WORKFLOW_STATUSES as readonly string[]).includes(
			run.status,
		);
		return askLinkState(events, live);
	}
}
