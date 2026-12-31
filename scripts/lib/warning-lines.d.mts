// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface Warning {
	kind: string;
	message: string;
	line: number;
}

export interface AllowEntry {
	match: string;
	why: string;
	ref: string;
}

export function findWarnings(text: string): Warning[];
export function readAllowlist(file: string): AllowEntry[];
export function unexpected(warnings: Warning[], allow: AllowEntry[]): Warning[];
export function summarize(warnings: Warning[]): string[];
