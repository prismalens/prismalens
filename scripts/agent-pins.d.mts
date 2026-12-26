// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export function agentPins(root?: string): {
	agent: string;
	cli: { package: string; version: string; channel: string };
	adapter?: { package: string; version: string };
}[];
