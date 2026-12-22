// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect } from "@playwright/test";
import { defineChecks, verdict } from "../bar";

/** #1101 category 3, Away view and catching up. */
export default defineChecks([
	{
		item: "3.1",
		async run({ page, open, device, sim }) {
			await open("/events", "events-page");
			const phone = await device();
			await phone.goto(`${sim.url}/events`);
			const titles = async (p: typeof page) => {
				const rows = p.getByTestId("event-list").getByTestId("event-row");
				await expect(rows.first()).toBeVisible();
				return rows.evaluateAll((els) =>
					els.map((el) => el.getAttribute("href") ?? el.textContent ?? ""),
				);
			};
			const desktop = await titles(page);
			const mobile = await titles(phone);
			await phone.close();
			return verdict(
				desktop.join() === mobile.join()
					? []
					: [
							`desktop lists ${desktop.length} unread changes, the phone ${mobile.length}, or in another order`,
						],
				`desktop and phone list the same ${desktop.length} unread changes`,
			);
		},
	},
	{
		item: "3.2",
		async run({ page, open }) {
			await open("/new");
			const home = page.getByTestId("home");
			await expect(home.getByTestId("composer-input")).toBeVisible();
			const fails: string[] = [];
			const links = await home.locator('a[href^="/threads/"]').count();
			if (links > 0) fails.push(`Home lists ${links} threads`);
			const unread = await page
				.getByTestId("thread-tree")
				.locator('[data-testid="thread-row"][data-unread]')
				.count();
			if (unread === 0) fails.push("no sidebar row is marked unread");
			return verdict(
				fails,
				`Home lists no threads; the sidebar marks ${unread} as unread`,
			);
		},
	},
	{
		item: "3.3",
		async run({ page, open }) {
			await open("/events", "events-page");
			const changes = page.getByTestId("event-list").getByTestId("event-row");
			await expect(changes.first()).toBeVisible();

			// Open the changed threads in turn until one lands on a divider.
			const lineCount = await changes.count();
			const fails: string[] = [];
			let text = "";
			let inView = false;
			let tried = 0;
			for (let i = 0; i < Math.min(lineCount, 5) && !text; i++) {
				if (i > 0) await open("/events", "events-page");
				const line = changes.nth(i);
				await expect(line).toBeVisible();
				await line.click();
				tried++;
				await expect(page.getByTestId("thread-page")).toBeVisible();
				const divider = page.getByTestId("unseen-divider");
				const shown = await expect(divider)
					.toBeVisible({ timeout: 8000 })
					.then(
						() => true,
						() => false,
					);
				if (shown) {
					text = (await divider.textContent())?.trim() ?? "";
					inView = await divider.evaluate((el) => {
						const r = el.getBoundingClientRect();
						return r.top >= 0 && r.bottom <= innerHeight;
					});
				}
			}

			if (lineCount === 0) fails.push("no changed thread to open");
			else if (!text) {
				fails.push(
					`none of ${tried} changed threads opened at an unseen divider`,
				);
			} else {
				if (!/\d+\s+new since/i.test(text)) {
					fails.push(
						`unseen divider text does not match "N new since ...": "${text}"`,
					);
				}
				if (!inView) fails.push("the unseen divider is not in the viewport");
			}

			return verdict(
				fails,
				`thread ${tried} of ${lineCount} lands on the divider "${text}" in view`,
			);
		},
	},
	{
		item: "3.5",
		async run({ page, open }) {
			await open("/new");
			const tree = page.getByTestId("thread-tree");
			await expect(tree).toBeVisible();

			const countEl = page.getByTestId("thread-section-needs-count");
			await expect(countEl).toBeVisible();
			const countText = (await countEl.textContent())?.trim() ?? "";
			const count = Number.parseInt(countText, 10);

			// The title follows the count a moment later; give it the time a person would.
			await expect(page)
				.toHaveTitle(new RegExp(`^\\(${count}\\) `), { timeout: 10_000 })
				.catch(() => undefined);
			const title = await page.title();
			const fails: string[] = [];

			if (count > 0) {
				const expectedPrefix = `(${count})`;
				if (!title.startsWith(expectedPrefix)) {
					fails.push(
						`tab title "${title}" does not start with needs-you count prefix "${expectedPrefix}"`,
					);
				}
			} else {
				fails.push(`needs-you count is ${count}, expected > 0`);
			}

			return verdict(
				fails,
				`tab title "${title}" carries needs-you count (${count})`,
			);
		},
	},
	{
		item: "3.6",
		async run({ page, open }) {
			await open("/events", "events-page");
			const eventsPage = page.getByTestId("events-page");
			await expect(eventsPage).toBeVisible();

			const list = page.getByTestId("event-list");
			await expect(list).toBeVisible();

			const fails: string[] = [];
			const unreadTab = list.locator('[role="tab"]:has-text("Unread")');
			const allTab = list.locator('[role="tab"]:has-text("All")');

			if (!(await unreadTab.isVisible().catch(() => false))) {
				fails.push("Unread tab is missing from event list");
			}
			if (!(await allTab.isVisible().catch(() => false))) {
				fails.push("All tab is missing from event list");
			}

			const markAll = page.getByTestId("events-mark-all");
			if (!(await markAll.isVisible().catch(() => false))) {
				fails.push("Mark all read button is missing from event list");
			} else {
				const markAllText = (await markAll.textContent())?.trim() ?? "";
				if (!markAllText.includes("Mark all read")) {
					fails.push(
						`button text is "${markAllText}", expected "Mark all read"`,
					);
				}
			}

			return verdict(
				fails,
				"event list at /events has Unread and All tabs and Mark all read button",
			);
		},
	},
	{
		item: "3.7",
		async run({ page, open }) {
			await open("/events", "events-page");
			const list = page.getByTestId("event-list");
			await expect(list).toBeVisible();

			// Switch to All tab to ensure full coverage
			const allTab = list.locator('[role="tab"]:has-text("All")');
			await allTab.click();

			await expect(page.getByRole("status", { name: "Loading" }))
				.not.toBeVisible({ timeout: 10000 })
				.catch(() => {});

			const rows = list.getByTestId("event-row");
			await rows
				.first()
				.waitFor({ state: "visible", timeout: 10000 })
				.catch(() => {});
			const count = await rows.count();

			const fails: string[] = [];
			if (count === 0) {
				fails.push("no event rows found in event list");
			}

			const api = await page.request.get(
				"/api/attention/events?filter=all&limit=200",
			);
			const body = (await api.json()) as {
				events: { thread: { kind: string; incident: unknown } }[];
			};
			const incidents = body.events.filter((e) => e.thread.incident).length;
			const chats = body.events.filter(
				(e) => !e.thread.incident && e.thread.kind === "chat",
			).length;
			if (incidents === 0) fails.push("no incident thread has an event");
			if (chats === 0) fails.push("no chat thread has an event");

			return verdict(
				fails,
				`event list shows ${count} rows; the server's ${body.events.length} events cover ${incidents} incident and ${chats} chat events`,
			);
		},
	},
]);
