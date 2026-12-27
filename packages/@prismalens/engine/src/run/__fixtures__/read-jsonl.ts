// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";

/** The log's whole lines. Its writer may be mid-append, so text after the last newline is not a line yet. */
export const readJsonl = <T>(path: string): T[] =>
	readFileSync(path, "utf8")
		.split("\n")
		.slice(0, -1)
		.map((line) => JSON.parse(line) as T);
