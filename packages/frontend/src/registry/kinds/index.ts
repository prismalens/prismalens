// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { action } from "./action";
import { behaviour } from "./behaviour";
import { block } from "./block";
import { condition } from "./condition";
import { lens } from "./lens";
import { setting } from "./setting";
import { surface } from "./surface";

/** Every open kind. A kind missing here fails the guards' manifest check. */
export const kinds = [
	action,
	behaviour,
	block,
	condition,
	lens,
	setting,
	surface,
] as const;
