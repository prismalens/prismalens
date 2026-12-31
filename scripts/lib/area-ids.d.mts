// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export interface Area {
	id: string;
	roots: readonly string[];
}
export const CORE: "core";
export const SPEC: RegExp;
export function parentOf(id: string): string | null;
export function related(a: string, b: string): boolean;
export function ownersOf(path: string, areas: readonly Area[]): string[];
export function areaTags(text: string): string[];
