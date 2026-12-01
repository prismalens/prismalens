// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { resolve } from "node:path";

/**
 * A UNC share or device namespace (`\host\share`, `//host`, `\?\`, `\.\`): opening one reaches
 * another machine, and on Windows sends the user's NTLM hash. String work only, so the check itself
 * never touches the network. The raw input is tested too: `\h` alone resolves to `C:\h`.
 */
export function isRemotePath(p: string): boolean {
	const twoSeparators = /^[\\/]{2}/;
	return twoSeparators.test(p) || twoSeparators.test(resolve(p));
}
