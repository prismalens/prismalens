// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
/** The `ServiceIntegration.config` key that holds a service's own PromQL metric (Q2b): chart fallback only, never a fix check. */
export const SERVICE_METRIC_CONFIG_KEY = "metric";

/** The charted value's unit, from the metric names' Prometheus suffixes; `/s` after rate(). */
export const MetricUnitSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["s", "bytes", "ratio", "percent", "count", "bytes/s", "count/s"]),
);
export type MetricUnit = z.infer<typeof MetricUnitSchema>;
