// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";

/**
 * A UNC share or device namespace (`\\host\share`, `//host`, `\\?\`, `\\.\`): opening one makes
 * Windows sign in to that host as the user. String work only, so the check never touches the network;
 * the raw input is tested too, since `\\h` alone resolves to `C:\h`.
 */
export function isRemotePath(p: string): boolean {
	const twoSeparators = /^[\\/]{2}/;
	return twoSeparators.test(p) || twoSeparators.test(resolve(p));
}
