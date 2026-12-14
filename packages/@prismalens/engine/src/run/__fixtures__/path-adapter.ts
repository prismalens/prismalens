// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { vi } from "vitest";

const PROTOCOL_2 = `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
	const msg = JSON.parse(line);
	if (msg.method === "initialize")
		process.stdout.write(\`\${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 2, agentInfo: { name: "path-adapter", version: "9.8.7" } } })}\\n\`);
});
`;

/** Stubs PATH with a protocol-2 adapter and its CLI; the caller unstubs and removes `dir`. */
export function stubPathAdapter(bin: string, cli: string) {
	const dir = mkdtempSync(join(tmpdir(), "pl-path-adapter-"));
	const script = join(dir, "protocol-2.mjs");
	writeFileSync(script, PROTOCOL_2);
	const exe = (name: string, run: string, sh: string) => {
		const file = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
		writeFileSync(
			file,
			process.platform === "win32" ? `@${run}\r\n` : `#!/bin/sh\n${sh}\n`,
		);
		chmodSync(file, 0o755);
		return file;
	};
	const node = `"${process.execPath}" "${script}"`;
	const adapter = exe(bin, node, `exec ${node}`);
	exe(cli, "echo 1.0.0", "echo 1.0.0");
	const system =
		process.platform === "win32"
			? join(process.env.SystemRoot ?? "C:/Windows", "System32")
			: "/bin";
	vi.stubEnv("PATH", [dir, dirname(process.execPath), system].join(delimiter));
	return { dir, adapter };
}

/** Windows paths differ only by case between PATH lookup and the file written. */
export function samePath(p: string | undefined) {
	return process.platform === "win32" ? p?.toLowerCase() : p;
}
