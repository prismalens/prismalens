// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a device holds open: answers still being sent and terminal sockets. Removing its access ends
 * them, since the sign-in check ran only when each began.
 */
export class DeviceConnections {
	private readonly open = new Map<string, Map<object, () => void>>();
	/** A request checked just before the removal registers just after it. */
	private readonly ended = new Set<string>();

	/** Holds `close` until the returned release; `key` lets `end` spare one. */
	hold(deviceId: string, close: () => void, key: object = close): () => void {
		if (this.ended.has(deviceId)) {
			close();
			return () => {};
		}
		const held = this.open.get(deviceId) ?? new Map<object, () => void>();
		this.open.set(deviceId, held.set(key, close));
		return () => {
			held.delete(key);
			if (!held.size && this.open.get(deviceId) === held)
				this.open.delete(deviceId);
		};
	}

	/** `spare`: the request that removed the device, which may be the device's own. */
	end(deviceId: string, spare?: object): void {
		this.ended.add(deviceId);
		for (const [key, close] of this.open.get(deviceId) ?? [])
			if (key !== spare) close();
		this.open.delete(deviceId);
	}
}

/** One per process, like the server whose connections it holds. */
export const deviceConnections = new DeviceConnections();
