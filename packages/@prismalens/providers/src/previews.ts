// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PreviewRegistry } from "./preview.ts";
import { builtIn, type PreviewId } from "./registry.gen.ts";

export {
	definePreview,
	type PreviewDef,
	PreviewRegistry,
	type PreviewSpec,
	type PreviewTrack,
} from "./preview.ts";
export type { PreviewId };

export const previews = new PreviewRegistry(builtIn);
