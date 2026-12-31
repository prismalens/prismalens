// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The installed package's folder: three above the built `dist/src/cli/`. */
export const packageRoot = (): string =>
	resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
