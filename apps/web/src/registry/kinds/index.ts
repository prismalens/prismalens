// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { action } from "./action";
import { area } from "./area";
import { behaviour } from "./behaviour";
import { block } from "./block";
import { condition } from "./condition";
import { lens } from "./lens";
import { panelTab } from "./panelTab";
import { setting } from "./setting";
import { surface } from "./surface";

/** Every open kind. A kind missing here fails the guards' manifest check. */
export const kinds = [
	action,
	area,
	behaviour,
	block,
	condition,
	lens,
	panelTab,
	setting,
	surface,
] as const;
