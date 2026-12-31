// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Pages that take the whole window, with no thread list or docks: a person manages things there, or answers an app. */
export const MANAGING = /^\/(settings|projects|schedules|connect)(\/|$)/;
export const managing = (pathname: string) => MANAGING.test(pathname);

/** Pages drawn without the app's frame; they run no change stream either. */
export const FRAMELESS = /^\/(pair|_design)/;
export const frameless = (pathname: string) => FRAMELESS.test(pathname);
