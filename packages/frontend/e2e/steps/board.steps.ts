// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, type Page } from "@playwright/test";
import {
	THREAD_RECORDS_PATH,
	threadPath,
} from "@prismalens/contracts/thread-paths";
import { investigateButton } from "../journeys/verb";
import { Given, Then, When } from "./fixtures";
import {
	acknowledge,
	clearStoredAlert,
	detail,
	LIVE,
	type Made,
	QUIET,
	resolveIncident,
	storedAlertCase,
	visit,
	waitForRun,
} from "./product";

interface World {
	inc?: Made;
	/** Incidents a scene made, by role. */
	named: Record<string, Made>;
}
const worlds = new WeakMap<Page, World>();
const w = (page: Page): World => {
	let x = worlds.get(page);
	if (!x) {
		x = { named: {} };
		worlds.set(page, x);
	}
	return x;
};
const inc = (page: Page): Made => {
	const i = w(page).inc;
	if (!i) throw new Error("no incident was made for this scenario");
	return i;
};
// --- First run ------------------------------------------------------------------

Given("a paired browser on a workspace with no incidents", async ({ page }) => {
	// Settings, Danger zone, Reset data: the product's own way to an empty workspace.
	// It refuses while runs are live, so the scenarios before this one's are stopped first.
	await expect
		.poll(
			async () => {
				for (const status of ["running", "pending"]) {
					const { data } = (await (
						await page.request.get(
							`/api${THREAD_RECORDS_PATH}?status=${status}&limit=100`,
						)
					).json()) as { data: { id: string }[] };
					for (const r of data)
						await page.request.post(`/api${threadPath(r.id)}/cancel`);
				}
				const reset = await page.request.post(
					"/api/settings/danger/reset-data",
					{
						data: { confirmation: "RESET" },
					},
				);
				return reset.ok();
			},
			{ timeout: 30_000, intervals: [1_000] },
		)
		.toBe(true);
});

Then("I see the Home question and the message box", async ({ page }) => {
	const home = page.getByTestId("home");
	await expect(home).toBeVisible();
	await expect(home.getByRole("heading")).toHaveText("What should we work on?");
	await expect(home.getByTestId("composer-input")).toBeVisible();
});

Given("no coding agent is on PATH", async ({ page, agents, $test }) => {
	agents.hide();
	const res = (await (
		await page.request.get("/api/settings/harnesses")
	).json()) as {
		harnesses: { label: string; installed: boolean }[];
	};
	const real = res.harnesses.filter((h) => h.installed).map((h) => h.label);
	$test.skip(
		real.length > 0,
		`this machine has ${real.join(", ")} on PATH outside the suite's fakes`,
	);
});

Then(
	"Home's agent chip says no agent is installed and opens Settings, Agents",
	async ({ page }) => {
		await visit(page, "/new");
		// Home's box carries the agent's readiness; not ready, it links to Settings (HomeComposer).
		const chip = page.getByTestId("home").getByTestId("composer-agent-ready");
		await expect(chip).toHaveAttribute("data-state", "missing");
		await expect(chip).toHaveAccessibleName(/: No agent installed$/);
		await chip.click();
		await expect(page).toHaveURL(/tab=agent/);
		await expect(page.getByTestId("settings-title")).toHaveText("Agents");
	},
);

When("I open an incident's Conversation", async ({ page, unique }) => {
	const made = await storedAlertCase(page, {
		name: unique("NoAgent"),
		service: QUIET,
		quiet: true,
	});
	// The box lives on Conversation (#673); with no run it opens on the draft.
	await visit(page, `/incidents/${made.id}/conversation`);
});

Then(
	'the box reads "No coding agent on this machine" with the install line, and "Investigate" is withheld',
	async ({ page }) => {
		const box = page.getByTestId("docked-composer");
		await expect(box).toContainText("No coding agent on this machine");
		await expect(box).toContainText("Install one:");
		await expect(box.getByTestId("composer-send")).toBeDisabled();
	},
);

// --- Incident page ----------------------------------------------------------------

Given("INC-1 is Triggered with no run yet", async ({ page, unique }) => {
	w(page).inc = await storedAlertCase(page, {
		name: unique("BandAction"),
		service: QUIET,
		quiet: true,
	});
});

const TABS = ["", "/conversation", "/report", "/alerts", "/timeline"];

When("I view INC-1's Overview", async ({ page }) => {
	await visit(page, `/incidents/${inc(page).id}`);
	await expect(page.getByTestId("incident-overview")).toBeVisible();
});

Then(
	"the header offers {string} in its menu, as no button of its own, and never {string}",
	async ({ page }, action: string, never: string) => {
		const header = page.getByTestId("incident-header");
		// With no report the state's primary is the summary's Next, not a header button (#1101).
		await expect(page.getByTestId("next-strip")).toBeVisible();
		await expect(page.getByTestId("header-resolve")).toHaveCount(0);
		await header.getByTestId("header-more").click();
		await expect(page.getByTestId("menu-resolve")).toHaveText(action);
		await expect(
			page.getByRole("menuitem", { name: never, exact: true }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(
			header.getByRole("button", { name: never, exact: true }),
		).toHaveCount(0);
	},
);

When("I open INC-1 and each of its tabs in turn", async ({ $test }) => {
	// The Thens load the record ten times; on a CI runner that sits at the default 30 s.
	$test.slow();
	// The Then walks the tabs; each one is read where it is shown.
});

Then("the band reads {string} on each", async ({ page }, action: string) => {
	for (const t of TABS) {
		await visit(page, `/incidents/${inc(page).id}${t}`);
		await expect(page.getByTestId("incident-state-band")).toBeVisible();
		await expect(
			page.getByTestId("incident-state-band").locator("[data-action]"),
		).toHaveText(action);
	}
});

When("I acknowledge", async ({ page }) => {
	await visit(page, `/incidents/${inc(page).id}`);
	await page.getByTestId("band-acknowledge").click();
	await expect(page.getByTestId("band-status")).toHaveText("Acknowledged");
});

Then(
	"the band reads {string} on every tab and never {string}",
	async ({ page }, action: string, never: string) => {
		for (const t of TABS) {
			await visit(page, `/incidents/${inc(page).id}${t}`);
			const band = page.getByTestId("incident-state-band");
			await expect(band.locator("[data-action]")).toHaveText(action);
			await expect(
				band.getByRole("button", { name: never, exact: true }),
			).toHaveCount(0);
		}
	},
);

// --- Resolve, reopen, refire ---------------------------------------------------------

/** Resolve is a header button only beside a finished report; otherwise it is the ⋯ menu's row (#1101). */
async function expectResolveOffered(page: Page) {
	await expect(page.getByTestId("header-reopen")).toHaveCount(0);
	await page.getByTestId("header-more").click();
	await expect(page.getByTestId("menu-resolve")).toHaveText("Resolve");
	await page.keyboard.press("Escape");
}

Given(
	"INC-1 is Acknowledged with one alert still firing",
	async ({ page, unique }) => {
		const made = await storedAlertCase(page, {
			name: unique("PoolExhausted"),
			service: LIVE,
			session: "success",
		});
		await waitForRun(
			page,
			made.id,
			(r) => r.status === "completed",
			"the report",
		);
		await acknowledge(page, made.id);
		w(page).inc = made;
		await visit(page, `/incidents/${made.id}`);
	},
);

When('I press "Resolve" in the band', async ({ page }) => {
	await page.getByTestId("header-resolve").click();
	// The Given leaves one alert firing, so Resolve always asks first.
	await expect(page.getByTestId("resolve-firing-confirm")).toBeVisible();
	await page.getByTestId("resolve-anyway").click();
	await expect(page.getByTestId("resolve-dialog")).toBeVisible();
});

Then(
	"the dialog says 1 alert is still firing and that a refire opens a new incident naming this one",
	async ({ page }) => {
		await expect(page.getByTestId("resolve-still-firing")).toHaveText(
			"1 alert is still firing in Alertmanager. Resolving ends it here; if it fires again, a new incident opens and names this one.",
		);
	},
);

Then(
	'"Cause" is prefilled with the report\'s answer in the normal text colour, labelled "from the report, edit if wrong", and "Category" is prefilled from the report',
	async ({ page }) => {
		const dialog = page.getByTestId("resolve-dialog");
		const cause = dialog.getByTestId("resolve-cause");
		await expect(cause).toHaveValue(
			/d37d888 dropped ix_books_owner_lower_title/,
		);
		const [color, text1] = await cause.evaluate((el) => {
			const probe = document.createElement("span");
			probe.style.color = "var(--text-1)";
			document.body.append(probe);
			const c = getComputedStyle(probe).color;
			probe.remove();
			return [getComputedStyle(el).color, c];
		});
		expect(color).toBe(text1);
		await expect(dialog.getByTestId("resolve-cause-note")).toHaveText(
			"from the report, edit if wrong",
		);
		await expect(dialog.getByTestId("resolve-category")).toHaveText("Code");
		await expect(dialog).toContainText("Category from the report");
	},
);

Then(
	'the band reads "Resolved" with "Reopen" as its action',
	async ({ page }) => {
		await expect(page.getByTestId("next-text")).toContainText("Resolved");
		await expect(page.getByTestId("header-reopen")).toHaveText("Reopen");
	},
);

Then(
	'the Overview shows "Cause" with the text and an "Edit" control',
	async ({ page }) => {
		// The summary's Next line carries the recorded cause once it ended (#1101).
		await visit(page, `/incidents/${inc(page).id}`);
		await expect(page.getByTestId("next-text")).toContainText(
			/Your recorded cause: .*d37d888/,
		);
		await page.getByTestId("header-more").click();
		await expect(page.getByTestId("menu-editCause")).toHaveText("Edit cause");
		await page.keyboard.press("Escape");
	},
);

Then("the alert reads resolved with the incident", async ({ page }) => {
	const alert = (await detail(page, inc(page).id)).alerts?.[0];
	expect(alert?.status).toBe("resolved");
});

Given("INC-1 is Acknowledged", async ({ page, unique }) => {
	const made = await storedAlertCase(page, {
		name: unique("CheckoutSlow"),
		service: QUIET,
		quiet: true,
	});
	await acknowledge(page, made.id);
	w(page).inc = made;
});

When("the stored alert clears", async ({ page }) => {
	await clearStoredAlert(page, inc(page).id);
});

Then(
	'the band reads "Alerts cleared" with "Resolve" as its action',
	async ({ page }) => {
		await visit(page, `/incidents/${inc(page).id}`);
		await expect(page.getByTestId("next-text")).toContainText(
			/Resolved|Every alert has cleared/,
		);
		await expectResolveOffered(page);
	},
);

Given("INC-1 is Resolved with a cause", async ({ page, unique }) => {
	const made = await storedAlertCase(page, {
		name: unique("PoolCapped"),
		service: QUIET,
		quiet: true,
	});
	await resolveIncident(page, made.id, { actualCause: "pool capped at 10" });
	w(page).inc = made;
});

When('I press "Reopen" and confirm', async ({ page }) => {
	await visit(page, `/incidents/${inc(page).id}`);
	await page.getByTestId("header-reopen").click();
	await page.getByTestId("confirm-reopen-incident").click();
});

Then("the reopened incident offers Resolve", async ({ page }) => {
	await expectResolveOffered(page);
});

When("I start a run from the box", async ({ page }) => {
	await visit(page, `/incidents/${inc(page).id}/conversation?thread=new`);
	await page
		.getByTestId("composer-input")
		.fill("fake-session:live check the pool");
	await (await investigateButton(page)).click();
	await waitForRun(
		page,
		inc(page).id,
		(r) => r.status === "running",
		"the run",
	);
});

Then("the sidebar lists the working run on INC-1", async ({ page }) => {
	await expect(
		page
			.getByTestId("thread-list")
			.locator(`a[href^="/incidents/${inc(page).id}"]`)
			.first(),
	).toBeVisible();
});

// #673 w37: Merge into…
const ORDERS = { name: "pr2-orders", displayName: "Orders API" } as const;

Given(
	"INC-1 on one service and INC-2 on another, both open",
	async ({ page, unique }) => {
		w(page).named.target = await storedAlertCase(page, {
			name: unique("MergeTarget"),
			service: QUIET,
			quiet: true,
		});
		w(page).named.source = await storedAlertCase(page, {
			name: unique("MergeSource"),
			service: ORDERS,
			quiet: true,
		});
	},
);

When(
	'I pick "Merge into…" in INC-2\'s band menu, choose INC-1 and confirm',
	async ({ page }) => {
		const { source, target } = w(page).named;
		await visit(page, `/incidents/${source.id}`);
		await page.getByTestId("header-more").click();
		await page.getByTestId("menu-merge").click();
		await page.getByTestId("merge-search").fill(`INC-${target.number}`);
		await page
			.getByTestId("merge-option")
			.and(page.locator(`[data-number="${target.number}"]`))
			.click();
		await expect(page.getByTestId("merge-dialog")).toContainText(
			`Merge INC-${source.number} into INC-${target.number}?`,
		);
		await expect(page.getByTestId("merge-sentence")).toHaveText(
			`Its 1 alert moves to INC-${target.number} and INC-${source.number} ends as merged. Its runs stay here.`,
		);
		await page.getByTestId("confirm-merge").click();
	},
);

Then(
	'I am on INC-1, it carries both alerts, and its Timeline reads "Merged INC-2: 1 alert from Orders API"',
	async ({ page }) => {
		const { source, target } = w(page).named;
		await expect(page).toHaveURL(new RegExp(`/incidents/${target.id}`));
		await expect((await detail(page, target.id)).alerts).toHaveLength(2);
		await expect(page.getByTestId("changes-timeline")).toContainText(
			`Merged INC-${source.number}: 1 alert from Orders API`,
		);
	},
);

Then(
	"INC-2 names its merge target and offers neither Reopen nor Merge",
	async ({ page }) => {
		const { source, target } = w(page).named;
		await visit(page, `/incidents/${source.id}`);
		await expect(page.getByTestId("header-state")).toHaveText(
			`Merged into INC-${target.number}`,
		);
		await page.getByTestId("header-more").click();
		await expect(page.getByTestId("menu-mergedInto")).toBeVisible();
		await expect(page.getByTestId("header-reopen")).toHaveCount(0);
		await expect(page.getByTestId("menu-merge")).toHaveCount(0);
		await page.keyboard.press("Escape");
	},
);
