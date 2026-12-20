// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";

export type RunRef = NonNullable<
	IncidentWithRelations["investigations"]
>[number];
