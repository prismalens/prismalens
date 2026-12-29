// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { icacls, windowsUser } from "prismalens/host/config";
import { rmdirSync, rmSync } from "prismalens/host/config/held-files";

// Chromium grants lpacContentNetworkService access in content/browser/network_sandbox.cc (#1520).
const NETWORK_SERVICE =
	"S-1-15-3-1024-395641907-2340533657-1796656376-1949871151-3167452726-3934347287-2361051074-3061173417";

function restricted(
	acl: string,
	{ sid: user, local }: ReturnType<typeof windowsUser>,
): boolean {
	const [header, ...entries] = acl.split("(");
	if (!/^D:P(?:AR)?(?:AI)?$/.test(header)) return false;
	const required = new Set([user, "SY", "BA"]);
	const aliases = new Map([
		["S-1-5-18", "SY"],
		["S-1-5-32-544", "BA"],
	]);
	// SDDL abbreviates the built-in local Administrator as LA. Domain admins also use RID 500 (#1520).
	if (local && user.endsWith("-500")) aliases.set("LA", user);
	for (const entry of entries) {
		const match = /^A;([A-Z]*);[A-Za-z0-9]+;;;([A-Z0-9-]+)\)$/.exec(entry);
		if (!match) return false;
		const [, flags, sid] = match;
		const principal = aliases.get(sid) ?? sid;
		if (principal === NETWORK_SERVICE) continue;
		if (principal !== user && principal !== "SY" && principal !== "BA")
			return false;
		if (flags.includes("OI") && flags.includes("CI") && !flags.includes("IO"))
			required.delete(principal);
	}
	return required.size === 0;
}

function restrictWindowsProfile(root: string) {
	const account = windowsUser();
	const { sid } = account;
	const scratch = mkdtempSync(join(tmpdir(), "pl-acl-"));
	const file = join(scratch, "acl");
	const readAcl = () => {
		// /save emits SDDL independent of the Windows display language (#1520).
		icacls([root, "/save", file, "/q"]);
		return readFileSync(file, "utf16le").trim().split(/\r?\n/).at(-1) ?? "";
	};
	try {
		const pending = join(root, ".restricting");
		if (restricted(readAcl(), account) && !existsSync(pending)) return;
		mkdirSync(pending, { recursive: true });
		const grants = [sid, "S-1-5-18", "S-1-5-32-544"].map(
			(id) => `*${id}:(OI)(CI)F`,
		);
		icacls([root, "/inheritance:r", "/grant:r", ...grants]);
		if (!restricted(readAcl(), account)) {
			// A moved profile can have explicit grants in addition to inherited ones.
			icacls([root, "/reset"]);
			icacls([root, "/inheritance:r", "/grant:r", ...grants]);
			const actual = readAcl();
			if (!restricted(actual, account))
				throw new Error(`Unexpected browser permissions for ${sid}: ${actual}`);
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
