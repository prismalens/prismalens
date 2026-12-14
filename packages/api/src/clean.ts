// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATABASE_FILE, homePaths, readHomeMarker } from "@prismalens/config";
import { z } from "zod";
import { secretDirectories } from "./infrastructure/dispatch/secret-files.js";
import {
	cleanStorage,
	LOCATIONS_KEY,
} from "./modules/run-workspaces/clean-storage.js";

export async function cleanFromCli(mode: "manual" | "inspect") {
	const { home } = homePaths();
	if (!readHomeMarker(home)) return { bytes: 0, skipped: [], secretFiles: [] };
	const result = await cleanMarkedHome(home, mode);
	const secretFiles =
		mode === "manual"
			? secretDirectories(join(home, "tmp"))
					.map((directory) => join(directory, "value"))
					.filter((path) => existsSync(path))
			: [];
	return { ...result, secretFiles };
}

async function cleanMarkedHome(home: string, mode: "manual" | "inspect") {
	const database = join(home, DATABASE_FILE);
	if (!existsSync(database)) return cleanStorage(home, mode, async () => null);
	const { openReadOnlyDatabase } = await import(
		"@prismalens/database/readonly"
	);
	const prisma = openReadOnlyDatabase(database);
	try {
		const row = await prisma.setting.findUnique({
			where: { key: LOCATIONS_KEY },
			select: { value: true },
		});
		const locations = row
			? z.array(z.string()).parse(JSON.parse(row.value))
			: [];
		return await cleanStorage(
			home,
			mode,
			(id) =>
				prisma.investigation.findUnique({
					where: { id },
					select: { status: true, endReason: true },
				}),
			locations,
		);
	} finally {
		await prisma.$disconnect();
	}
}
