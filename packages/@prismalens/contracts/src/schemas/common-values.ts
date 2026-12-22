// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the shell reads these without loading a schema (#1130).

/** Severities, most urgent first. */
export const SEVERITIES = [
	"critical",
	"high",
	"medium",
	"low",
	"info",
] as const;
