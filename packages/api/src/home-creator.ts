// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setHomeCreator } from "@prismalens/config";
import { resolveServiceVersion } from "./shared/utils/service-version.js";

// Imported first by main.ts: modules it imports open the home while loading.
setHomeCreator(resolveServiceVersion());
