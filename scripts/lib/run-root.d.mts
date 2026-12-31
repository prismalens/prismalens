// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface RunRoot {
	root: string;
	env: {
		PRISMALENS_TEST_ROOT: string;
		TMPDIR: string;
		TEMP: string;
		TMP: string;
	};
	remove: () => void;
}
export function createRunRoot(): RunRoot;
export function holdRunRoot(root: string): void;
export function reapRunRoots(dir?: string): void;
export function ownRunRoot(
	failed?: (root: string, error: Error) => void,
): RunRoot;
