// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Pages where a person manages things: they take the whole window, with no thread list or docks. */
export const MANAGING = /^\/(settings|projects|schedules)(\/|$)/;
export const managing = (pathname: string) => MANAGING.test(pathname);

/** Pages drawn without the app's frame; they run no change stream either. */
export const FRAMELESS = /^\/(pair|_design)/;
export const frameless = (pathname: string) => FRAMELESS.test(pathname);
