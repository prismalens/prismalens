// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { entryPoint } from "./entry-point.ts";
import { folderApp } from "./folder-app.ts";
import { installOwner } from "./install-owner.ts";
import { preview } from "./preview.ts";
import { provider } from "./provider.ts";

/** Every kind this host declares; the generator also finds them by scanning this folder. */
export const kinds = [
	entryPoint,
	folderApp,
	installOwner,
	preview,
	provider,
] as const;
