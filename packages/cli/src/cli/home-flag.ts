// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** `--home` on every command that opens the home; bin/prismalens.ts applies it over PRISMALENS_HOME. */
export const HOME_FLAG = {
	type: "string",
	description:
		"Folder for the PrismaLens home: data, secrets and logs. Overrides PRISMALENS_HOME; the default is ~/.prismalens",
} as const;
