// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type AttentionSignal,
	type Delivery,
	type DeliveryClient,
	decideAttention,
	eligibleNotice,
	type NotifyPrefs,
} from "@prismalens/contracts";

export const DELIVERY_LIMIT = 200;
const BURST_MS = 120_000;
const LEASE_MS = 60_000;

function cause(event: AttentionSignal) {
	return (event.kind === "blocked" || event.kind === "limited") && event.detail
		? JSON.stringify([event.account, event.kind, event.detail, event.resetsAt])
		: event.id;
}

class Device {
	clients = new Map<string, DeliveryClient & { at: number }>();
	latestTime = 0;
	seen = new Set<string>();
	announced = new Set<string>();
	until = 0;
	members = new Map<string, string>();
	nativeCauses = new Set<string>();
}

export class DeliveryDesk {
	private readonly devices = new Map<string, Device>();

	needsBaseline(scope: string, client: DeliveryClient) {
		return client.reset || !this.devices.get(scope)?.clients.has(client.id);
	}

	target(scope: string) {
		const members = this.devices.get(scope)?.members;
		if (!members?.size) return null;
		const eventId = [...members.keys()].at(-1);
		if (!eventId) return null;
		return {
			eventId,
			threadId:
				new Set(members.values()).size === 1
					? (members.get(eventId) ?? null)
					: null,
		};
	}

	update(
		scope: string,
		client: DeliveryClient,
		events: readonly AttentionSignal[],
		prefs: NotifyPrefs,
		now: number,
		hidden: readonly string[] = [],
	): Delivery | null {
		for (const [key, device] of this.devices) {
			for (const [id, lease] of device.clients) {
				if (now - lease.at > LEASE_MS && (scope !== key || id !== client.id))
					device.clients.delete(id);
			}
			if (!device.clients.size) this.devices.delete(key);
		}
		const device = this.devices.get(scope) ?? new Device();
		this.devices.set(scope, device);
		if (client.leave) {
			device.clients.delete(client.id);
			return null;
		}
		const baseline = this.needsBaseline(scope, client);
		device.clients.set(client.id, { ...client, at: now });
		const clients = [...device.clients.values()];
		const capable = clients.filter(
			(c) => c.native !== false || prefs.mode === "sound",
		);
		const owner =
			clients.filter((c) => c.focused).sort((a, b) => b.at - a.at)[0] ??
			capable.find((c) => c.shell) ??
			(client.native === false ? capable[0] : undefined) ??
			client;
		if (owner.id !== client.id) return null;

		// Reading a page can bring older unread events back into the bounded feed.
		const fresh = events.filter(
			(e) =>
				!device.seen.has(e.id) &&
				(e.occurredAt ?? Infinity) >= device.latestTime,
		);
		// At the newest timestamp, remember only baseline history and IDs actually displayed.
		// A later arrival can stay below the page until someone reads a visible event.
		const latestTime = events.at(-1)?.occurredAt ?? 0;
		if (latestTime > device.latestTime) {
			device.latestTime = latestTime;
			device.seen.clear();
		}
		if (baseline) for (const id of hidden) device.seen.add(id);
		for (const event of events)
			if ((event.occurredAt ?? device.latestTime) === device.latestTime)
				device.seen.add(event.id);
		const causes = new Set(events.map(cause));
		for (const key of device.announced)
			if (!causes.has(key)) device.announced.delete(key);
		const eligible = new Set(
			events.filter((e) => eligibleNotice(e, prefs)).map((e) => e.id),
		);
		device.members.clear();
		for (const key of device.nativeCauses)
			if (!causes.has(key)) device.nativeCauses.delete(key);
		for (const e of events)
			if (eligible.has(e.id) && device.nativeCauses.has(cause(e)))
				device.members.set(e.id, e.threadId);
		if (baseline || !fresh.length) return null;
		const candidates = fresh
			.filter((e) => !device.announced.has(cause(e)))
			.map((event) => ({
				event,
				decision: decideAttention(event, prefs, {
					focused: client.focused,
					viewing: client.viewing,
					permission: client.native === false ? "denied" : "granted",
				}),
			}))
			.filter(({ decision: d }) => d.toast || d.os || d.sound);
		const latest = candidates.at(-1);
		if (!latest) return null;
		const interrupt = client.focused || now >= device.until;
		const visual = latest.decision.os;
		const members = visual ? device.members : new Map<string, string>();
		if (interrupt && !client.focused) {
			device.members.clear();
			device.nativeCauses.clear();
			device.until = now + BURST_MS;
		}
		const selected = client.focused ? [latest] : candidates;
		const next = new Set(selected.map(({ event }) => cause(event)));
		for (const key of next) {
			device.announced.add(key);
			if (visual) device.nativeCauses.add(key);
		}
		for (const e of events)
			if (next.has(cause(e)) && eligible.has(e.id))
				members.set(e.id, e.threadId);
		const ids = new Set(members.values());
		return {
			channel: client.focused ? "app" : "native",
			interrupt,
			sound: interrupt && selected.some((pair) => pair.decision.sound),
			eventId: latest.event.id,
			kind: latest.event.kind,
			count: ids.size,
			threadId: ids.size === 1 ? latest.event.threadId : null,
		};
	}
}
