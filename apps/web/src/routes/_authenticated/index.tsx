// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The landing screen is Home at every width. What needs you is in the thread list,
 * never on Home (#1101 F3).
 */
import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/")({
	component: () => <Navigate to="/new" replace />,
});
