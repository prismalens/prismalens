// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmdirSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { icacls, windowsUserSid } from "@prismalens/config";

function restrictWindowsProfile(root: string) {
	const sid = windowsUserSid();
	const scratch = mkdtempSync(join(tmpdir(), "pl-acl-"));
	const file = join(scratch, "acl");
	const restricted = () => {
		// /save emits SDDL independent of the Windows display language (#1520).
		icacls([root, "/save", file, "/q"]);
		const acl = readFileSync(file, "utf16le").trim().split(/\r?\n/).at(-1);
		return acl === `D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FA;;;${sid})`;
	};
	try {
		const pending = join(root, ".restricting");
		if (restricted() && !existsSync(pending)) return;
		mkdirSync(pending, { recursive: true });
		const grants = [sid, "S-1-5-18", "S-1-5-32-544"].map(
			(id) => `*${id}:(OI)(CI)F`,
		);
		icacls([root, "/inheritance:r", "/grant:r", ...grants]);
		if (!restricted()) {
			// A moved profile can have explicit grants in addition to inherited ones.
			icacls([root, "/reset"]);
			icacls([root, "/inheritance:r", "/grant:r", ...grants]);
			if (!restricted()) throw new Error("Unexpected browser permissions.");
		}
		icacls(["*", "/reset", "/T", "/L", "/q"], root);
		rmdirSync(pending);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

export function prepareProfileDirectory(guest: string): string {
	const root = dirname(guest);
	for (const directory of [root, guest]) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		if (!lstatSync(directory).isDirectory())
			throw new Error("Expected a browser profile directory.");
		if (process.platform !== "win32") chmodSync(directory, 0o700);
	}
	if (process.platform === "win32") restrictWindowsProfile(root);
	return root;
}
