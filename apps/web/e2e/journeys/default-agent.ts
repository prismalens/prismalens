// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";

/** The agent the next person-started run takes: which one Auto ranks first is the app's call, so tests read it. */
export async function defaultAgent(
	page: Page,
): Promise<{ id: string; label: string }> {
	const res = await page.request.get("/api/settings/harnesses");
	expect(res.ok(), await res.text()).toBe(true);
	const body: {
		harnesses: { id: string; label: string }[];
		selection: { harness: string };
	} = await res.json();
	const label = body.harnesses.find(
		(h) => h.id === body.selection.harness,
	)?.label;
	expect(label, "the default agent is one of the listed agents").toMatch(/\S/);
	return { id: body.selection.harness, label: label as string };
}

export const escapeRegExp = (v: string) =>
	v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
