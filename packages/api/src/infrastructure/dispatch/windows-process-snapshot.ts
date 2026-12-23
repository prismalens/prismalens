// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { OsProcess } from "./harness-receipt.js";

const SYSTEM_PROCESS_INFORMATION = 5;
const STATUS_INFO_LENGTH_MISMATCH = 0xc0000004;
const FILETIME_UNIX_EPOCH_MS = 11_644_473_600_000n;

// The Win64 SYSTEM_PROCESS_INFORMATION prefix supplies all three fields in one
// kernel record, before any PID can be reopened as a different process (#1374).
const CREATION_TIME = 0x20;
const PROCESS_ID = 0x50;
const PARENT_ID = 0x58;
const HEADER_BYTES = 0x60;
const NAME = 0x38;
const SESSION_ID = 0x64;

/** A process as the kernel lists it: `birth` is its exact creation time, never rounded. */
export interface WindowsProcess extends OsProcess {
	birth: bigint;
	session: number;
	/** The program's file name, without its folder. */
	name: string;
}

async function bindQuery() {
	if (process.arch !== "x64" && process.arch !== "arm64") {
		throw new Error(
			`Unsupported Windows process snapshot architecture: ${process.arch}`,
		);
	}
	const { DataType, define, open } = await import("ffi-rs");
	const { I32, U32, U8Array } = DataType;
	const library = "ntdll.dll";
	open({ library, path: library });
	return define({
		NtQuerySystemInformation: {
			library,
			retType: I32,
			paramsType: [I32, U8Array, U32, U8Array],
		},
	}).NtQuerySystemInformation;
}

let query: ReturnType<typeof bindQuery> | undefined;

function readTable<T extends OsProcess>(
	table: Buffer,
	record: (basic: OsProcess, birth: bigint, offset: number) => T,
): T[] {
	const processes: T[] = [];
	for (let offset = 0; ; ) {
		if (offset + HEADER_BYTES > table.length)
			throw new Error("Truncated Windows process record");
		const next = table.readUInt32LE(offset);
		const pid = Number(table.readBigUInt64LE(offset + PROCESS_ID));
		const parent = Number(table.readBigUInt64LE(offset + PARENT_ID));
		const birth = table.readBigInt64LE(offset + CREATION_TIME);
		if (pid !== 0) {
			if (birth <= 0n) {
				throw new Error(`Windows process ${pid} has no readable creation time`);
			}
			processes.push(
				record(
					{
						pid,
						parent,
						created: Number(birth / 10_000n - FILETIME_UNIX_EPOCH_MS),
					},
					birth,
					offset,
				),
			);
		}
		if (next === 0) {
			if (!processes.some(({ pid }) => pid === process.pid)) {
				throw new Error("Windows process table omitted the current process");
			}
			return processes;
		}
		if (next < HEADER_BYTES)
			throw new Error("Invalid Windows process record offset");
		offset += next;
	}
}

export async function listWindowsProcesses(): Promise<OsProcess[]> {
	return readTable(await processTable(), (basic) => basic);
}

/** The same list with each process's exact birth, sign-in session and program name. */
export async function describeWindowsProcesses(): Promise<WindowsProcess[]> {
	const table = await processTable();
	const base = nameBase(table);
	return readTable(table, (basic, birth, offset) => {
		const at = Number(table.readBigUInt64LE(offset + NAME + 8) - base);
		const bytes = table.readUInt16LE(offset + NAME);
		return {
			...basic,
			birth,
			session: table.readUInt32LE(offset + SESSION_ID),
			name: bytes ? table.toString("utf16le", at, at + bytes) : "",
		};
	});
}

/** Name pointers are absolute; process 4 is always "System", which places the table in memory. */
function nameBase(table: Buffer): bigint {
	for (let offset = 0; ; ) {
		if (table.readBigUInt64LE(offset + PROCESS_ID) === 4n) {
			const at = table.indexOf(Buffer.from("System", "utf16le"), offset);
			if (at < 0) break;
			return table.readBigUInt64LE(offset + NAME + 8) - BigInt(at);
		}
		const next = table.readUInt32LE(offset);
		if (next < HEADER_BYTES || offset + next + HEADER_BYTES > table.length)
			break;
		offset += next;
	}
	throw new Error("Windows process table has no System process");
}

async function processTable(): Promise<Buffer> {
	query ??= bindQuery();
	const read = await query;
	const length = Buffer.alloc(4);
	let table = Buffer.alloc(256 * 1024);
	for (;;) {
		const status =
			read([SYSTEM_PROCESS_INFORMATION, table, table.length, length]) >>> 0;
		const bytes = length.readUInt32LE();
		if (status === 0 && bytes <= table.length) return table.subarray(0, bytes);
		if (status !== STATUS_INFO_LENGTH_MISMATCH || bytes <= table.length) {
			throw new Error(
				`Windows process query failed (NTSTATUS 0x${status.toString(16)})`,
			);
		}
		table = Buffer.alloc(bytes);
	}
}
