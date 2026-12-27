// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { containPrevious, osHost } from "./harness-receipt.js";

const tableFixture = vi.hoisted(() => ({
	rows: [] as Array<{ pid: number; parent: number; created: number | null }>,
}));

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
			const rows = tableFixture.rows;
			for (const [index, { pid, parent, created }] of rows.entries()) {
				const offset = index * recordBytes;
				const ticks =
					created === null ? 0n : 116_444_736_000_000_000n + BigInt(created) * 10_000n;
				table.writeUInt32LE(index === rows.length - 1 ? 0 : recordBytes, offset);
				table.writeBigInt64LE(ticks, offset + 0x20);
				table.writeBigUInt64LE(BigInt(pid), offset + 0x50);
				table.writeBigUInt64LE(BigInt(parent), offset + 0x58);
			}
			bytes.writeUInt32LE(rows.length * recordBytes);
			return 0;
		},
	}),
}));

it("an enumerated Windows root with unreadable creation time is neither contained nor killed", async () => {
	const rootPid = process.pid + 1;
	tableFixture.rows = [
		{ pid: process.pid, parent: process.ppid, created: 1 },
		{ pid: rootPid, parent: process.pid, created: null },
	];
	const host = { ...osHost(), platform: "win32" as const, kill: vi.fn(), sleep: async () => {} };
	expect(await containPrevious({ pid: rootPid, startedAt: 1 }, host)).toEqual({ gone: false, why: "listing-failed" });
	expect(host.kill).not.toHaveBeenCalled();
	await expect(host.list()).rejects.toThrow(`Windows process ${rootPid} has no readable creation time`);
});

it.each([
	["before every creation time", Date.UTC(1800, 0, 1)],
	["between creation times", Date.UTC(2026, 0, 1)],
	["after every creation time", Date.UTC(2200, 0, 1)],
] as const)("lists every live PID when the reader's clock is %s", async (_label, now) => {
	const rows = [
		{ pid: process.pid, parent: process.ppid, created: 0 },
		{ pid: process.pid + 1, parent: process.pid, created: Date.UTC(1900, 0, 1) },
		{ pid: process.pid + 2, parent: process.pid + 1, created: Date.UTC(2100, 0, 1) },
	];
	tableFixture.rows = rows;
	using clock = vi.spyOn(Date, "now").mockReturnValue(now);
	expect(await osHost().list()).toEqual(rows);
});
