// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Pages where a person manages things: they take the whole window, with no thread list or docks. */
export const MANAGING = /^\/(settings|projects|schedules|connect)(\/|$)/;
export const managing = (pathname: string) => MANAGING.test(pathname);
