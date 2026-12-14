// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	homeTree,
	SECRET_DIRECTORY_PREFIX as prefix,
} from "@prismalens/config";
import { Logger } from "@prismalens/logger";
import { z } from "zod";

const logger = new Logger({ context: "TurnSecretFiles" });

function remove(directory: string): boolean {
	try {
		removeValue(directory);
		return true;
	} catch {
		logger.warn(
			"Could not remove a temporary secret file. Run pl clean to list remaining files.",
		);
		return false;
	}
}

function removeValue(directory: string): void {
	if (!existsSync(directory) || !lstatSync(directory).isDirectory()) return;
	try {
		unlinkSync(join(directory, "value"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	rmdirSync(directory);
}

export function secretDirectories(tmp: string): string[] {
	if (!existsSync(tmp) || !lstatSync(tmp).isDirectory()) return [];
	return readdirSync(tmp, { withFileTypes: true })
		.filter(
			(entry) =>
				entry.isDirectory() &&
				entry.name.startsWith(prefix) &&
				z.uuid().safeParse(entry.name.slice(prefix.length)).success,
		)
		.map((entry) => join(tmp, entry.name));
}

export function sweepSecretFiles(): void {
	for (const directory of secretDirectories(homeTree.tmp(false)))
		remove(directory);
}

export class TurnSecretFiles {
	private readonly directories = new Set<string>();

	write(requestId: string, value: string): string {
		const tmp = homeTree.tmp();
		if (!lstatSync(tmp).isDirectory())
			throw new Error("Expected a private temporary directory.");
		const directory = join(tmp, prefix + z.uuid().parse(requestId));
		mkdirSync(directory, { mode: 0o700 });
		this.directories.add(directory);
		if (process.platform === "win32") {
			const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
			const account = execFileSync(
				join(system, "whoami.exe"),
				["/user", "/fo", "csv", "/nh"],
				{ windowsHide: true, encoding: "utf8", timeout: 5000 },
			);
			const sid = /,"(S-1-[\d-]+)"$/.exec(account.trim())?.[1];
			if (!sid) throw new Error("Could not identify the secret file owner.");
			execFileSync(
				join(system, "icacls.exe"),
				[directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`],
				{ windowsHide: true, timeout: 5000 },
			);
		}
		const path = join(directory, "value");
		writeFileSync(path, value, { flag: "wx", mode: 0o600 });
		return path;
	}

	clear(): void {
		for (const directory of this.directories) {
			if (remove(directory)) this.directories.delete(directory);
		}
	}
}
