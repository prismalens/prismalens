// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { HOME_API } from "@/lib/host/device-key";
import { createHostApi } from "@/lib/host/host-api";
import { createReadCursor } from "./read-cursor";

/** This page's own server. Another host's client comes from its session (`lib/host/session.ts`). */
export const homeReads = createReadCursor();
export const { client, orpc } = createHostApi({
	...HOME_API,
	reads: homeReads,
});

export type { Contract } from "@prismalens/wire";
export { ConnectionError } from "@/lib/host/host-api";
