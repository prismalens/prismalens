// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { copyFileSync, statSync, utimesSync } from "node:fs";
import { copyFile, stat, utimes } from "node:fs/promises";

// An index newer than its source can hide same-size edits. Round down to a whole
// second so even a filesystem with coarse timestamps makes Git recheck racy entries.
const seconds = (ns: bigint) => Number(ns / 1_000_000_000n);

export async function copyIndex(source: string, target: string) {
	const time = seconds((await stat(source, { bigint: true })).mtimeNs);
	await copyFile(source, target);
	await utimes(target, time, time);
}

export function copyIndexSync(source: string, target: string) {
	const time = seconds(statSync(source, { bigint: true }).mtimeNs);
	copyFileSync(source, target);
	utimesSync(target, time, time);
}
