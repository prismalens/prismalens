// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { containPrevious, osHost } from "./harness-receipt.js";

const { rootPid } = vi.hoisted(() => ({ rootPid: process.pid + 1 }));

vi.mock("ffi-rs", () => ({
	DataType: {},
	open: () => {},
	define: () => ({
		NtQuerySystemInformation: ([, table, , bytes]: [
			number,
			Buffer,
			number,
			Buffer,
		]) => {
			const recordBytes = 0x60;
			table.writeUInt32LE(recordBytes);
			table.writeBigUInt64LE(116_444_736_000_010_000n, 0x20);
			table.writeBigUInt64LE(BigInt(process.pid), 0x50);
			table.writeBigUInt64LE(BigInt(rootPid), recordBytes + 0x50);
			bytes.writeUInt32LE(2 * recordBytes);
			return 0;
		},
	}),
}));

it("an enumerated Windows root with unreadable creation time is neither contained nor killed", async () => {
	const host = { ...osHost(), platform: "win32" as const, kill: vi.fn(), sleep: async () => {} };
	expect(await containPrevious({ pid: rootPid, startedAt: 1 }, host)).toBe(false);
	expect(host.kill).not.toHaveBeenCalled();
	await expect(host.list()).rejects.toThrow(`Windows process ${rootPid} has no readable creation time`);
});
