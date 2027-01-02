// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What a standalone CLI archive is called and the one folder it holds.

// A Windows nightly unpacks into a short folder, to stay inside the path budget.
export const archiveRoot = (version, target) =>
	target === "win32-x64" && version.includes("-nightly.")
		? "pl"
		: `prismalens-${version}-${target}`;

export function archiveName(version, target) {
	const ext = target.startsWith("win32") ? "zip" : "tar.gz";
	return `prismalens-${version}-${target}.${ext}`;
}
