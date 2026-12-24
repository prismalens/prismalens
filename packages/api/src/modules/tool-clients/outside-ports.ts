// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The two ports outside apps reach PrismaLens on. Each home keeps its own pair; the first is 6474, 6475. */
export interface OutsidePorts {
	/** Apps on this computer, as `http://localhost:<port>`. */
	local: number;
	/** Where the HTTPS address's proxy points. */
	https: number;
}

let current: OutsidePorts | null = null;

export function setOutsidePorts(ports: OutsidePorts | null): void {
	current = ports;
}

/** The ports outside apps use, for a relay to refuse; empty while the feature is off. */
export function outsidePorts(): number[] {
	return current ? [current.local, current.https] : [];
}

/** The local address as apps are given it. */
export const localOrigin = (ports: OutsidePorts): string =>
	`http://localhost:${ports.local}`;

/** The addresses a thread's agent must not load from the person's own settings; empty while off. */
export function outsideAddresses(): string[] {
	return current ? [`${localOrigin(current)}/mcp`] : [];
}
