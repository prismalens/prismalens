// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A token, so the settings side can inject ManagedAgentsService without
// importing its module: that import closes a cycle through HarnessService.
export const MANAGED_AGENTS = Symbol("ManagedAgentsService");
