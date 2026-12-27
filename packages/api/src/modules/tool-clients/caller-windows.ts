// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { AGENT_MARK } from "@prismalens/agent-host";
import { describeWindowsProcesses } from "../../infrastructure/dispatch/windows-process-snapshot.js";
import type { CallerHost, MarkPresence } from "./caller.js";

const ERROR_INSUFFICIENT_BUFFER = 122;
const TCP_TABLE_OWNER_PID_ALL = 5;
/** `MIB_TCPROW_OWNER_PID` and `MIB_TCP6ROW_OWNER_PID`: where each keeps its ports and owner. */
const TCP4 = { family: 2, bytes: 24, local: 8, remote: 16, owner: 20 };
const TCP6 = { family: 23, bytes: 56, local: 20, remote: 44, owner: 52 };
/** PROCESS_QUERY_INFORMATION and PROCESS_VM_READ. */
const ACCESS = 0x0410;
const BASIC_INFORMATION = 0;
const TIMES = 4;
const WOW64_INFORMATION = 26;
// 64-bit PEB and RTL_USER_PROCESS_PARAMETERS fields.
const PEB_PARAMETERS = 0x20n;
const ENVIRONMENT = 0x80n;
const ENVIRONMENT_SIZE = 0x3f0n;
const MAX_ENVIRONMENT = 4 * 1024 * 1024;

async function bind() {
	if (process.arch !== "x64" && process.arch !== "arm64")
		throw new Error(`Unsupported architecture: ${process.arch}`);
	const { DataType, define, open } = await import("ffi-rs");
	const { I32, I64, U32, U8Array } = DataType;
	for (const library of ["ntdll", "iphlpapi", "kernel32"])
		open({ library, path: `${library}.dll` });
	return define({
		NtQueryInformationProcess: {
			library: "ntdll",
			retType: I32,
			paramsType: [I64, I32, U8Array, U32, U8Array],
		},
		GetExtendedTcpTable: {
			library: "iphlpapi",
			retType: U32,
			paramsType: [U8Array, U8Array, I32, U32, I32, U32],
		},
		OpenProcess: {
			library: "kernel32",
			retType: I64,
			paramsType: [U32, I32, U32],
		},
		ReadProcessMemory: {
			library: "kernel32",
			retType: I32,
			paramsType: [I64, I64, U8Array, I64, U8Array],
		},
		CloseHandle: { library: "kernel32", retType: I32, paramsType: [I64] },
	});
}

let bound: ReturnType<typeof bind> | undefined;
const native = () => {
	bound ??= bind();
	return bound;
};

async function ownersIn(
	row: typeof TCP4,
	clientPort: number,
	serverPort: number,
): Promise<number[]> {
	const { GetExtendedTcpTable } = await native();
	const size = Buffer.alloc(4);
	let table = Buffer.alloc(64 * 1024);
	for (;;) {
		size.writeUInt32LE(table.length);
		const status = GetExtendedTcpTable([
			table,
			size,
			0,
			row.family,
			TCP_TABLE_OWNER_PID_ALL,
			0,
		]);
		if (status === 0) break;
		if (status !== ERROR_INSUFFICIENT_BUFFER)
			throw new Error(`Windows connection table failed (${status})`);
		// Connections open between the two calls, so ask for more than it said.
		table = Buffer.alloc(size.readUInt32LE() + 64 * row.bytes);
	}
	const found: number[] = [];
	for (let i = 0; i < table.readUInt32LE(0); i++) {
		const at = 4 + i * row.bytes;
		if (
			table.readUInt16BE(at + row.local) === clientPort &&
			table.readUInt16BE(at + row.remote) === serverPort
		)
			found.push(table.readUInt32LE(at + row.owner));
	}
	return found;
}

async function owners(
	clientPort: number,
	serverPort: number,
): Promise<number[]> {
	const [v4, v6] = await Promise.all([
		ownersIn(TCP4, clientPort, serverPort),
		// `localhost` may be `::1`; a computer with IPv6 off may have no such table.
		ownersIn(TCP6, clientPort, serverPort).catch((): number[] => []),
	]);
	return [...v4, ...v6];
}

/** Whether `NAME=` starts an entry of a UTF-16 environment block. */
export function blockHas(block: Buffer, name: string): boolean {
	const entry = Buffer.from(`${name}=`, "utf16le");
	if (block.subarray(0, entry.length).equals(entry)) return true;
	return block.includes(Buffer.from(`\0${name}=`, "utf16le"));
}

async function mark(pid: number, birth: string): Promise<MarkPresence> {
	const call = await native();
	const handle = call.OpenProcess([ACCESS, 0, pid]);
	if (Number(handle) === 0) return "unknown";
	const done = Buffer.alloc(8);
	const query = (kind: number, bytes: number): Buffer | null => {
		const out = Buffer.alloc(bytes);
		return call.NtQueryInformationProcess([handle, kind, out, bytes, done]) ===
			0
			? out
			: null;
	};
	const read = (address: bigint, bytes: number): Buffer | null => {
		const out = Buffer.alloc(bytes);
		return call.ReadProcessMemory([handle, Number(address), out, bytes, done])
			? out
			: null;
	};
	const pointer = (address: bigint) => read(address, 8)?.readBigUInt64LE();
	try {
		// The open handle holds the number, so a matching birth stays true for the reads below.
		if (query(TIMES, 32)?.readBigInt64LE().toString() !== birth)
			return "unknown";
		// A 32-bit process keeps its environment in another layout, which is not read.
		if (query(WOW64_INFORMATION, 8)?.readBigUInt64LE() !== 0n) return "unknown";
		const peb = query(BASIC_INFORMATION, 48)?.readBigUInt64LE(8);
		const parameters = peb && pointer(peb + PEB_PARAMETERS);
		if (!parameters) return "unknown";
		const at = pointer(parameters + ENVIRONMENT);
		const size = Number(pointer(parameters + ENVIRONMENT_SIZE) ?? 0n);
		if (!at || size === 0 || size > MAX_ENVIRONMENT) return "unknown";
		const block = read(at, size);
		if (!block) return "unknown";
		const present = blockHas(block, AGENT_MARK);
		block.fill(0);
		return present ? "present" : "absent";
	} finally {
		call.CloseHandle([handle]);
	}
}

export function windowsCallerHost(): CallerHost {
	return {
		platform: "win32",
		owners,
		processes: async () =>
			(await describeWindowsProcesses()).map((p) => ({
				...p,
				birth: p.birth.toString(),
			})),
		mark: (p) => mark(p.pid, p.birth),
	};
}
