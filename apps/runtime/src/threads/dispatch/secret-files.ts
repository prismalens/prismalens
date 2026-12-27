// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { rmdirSync, unlinkSync } from "../../host/config/held-files.js";
import {
	homeTree,
	icacls,
	SECRET_DIRECTORY_PREFIX as prefix,
	windowsUser,
} from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";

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
			icacls([
				directory,
				"/inheritance:r",
				"/grant:r",
				`*${windowsUser().sid}:(OI)(CI)F`,
			]);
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
