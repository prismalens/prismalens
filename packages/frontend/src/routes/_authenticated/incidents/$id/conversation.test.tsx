// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useIncidentRecord } from "@/components/incidents/record-context";
import { incidentKeys } from "@/lib/api/hooks/use-incidents-orpc";
import { renderWithApp } from "@/test/render";
import { Route } from "./conversation";

let search: { thread?: string } = {};

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: { component: React.ComponentType }) => ({
		options,
		useParams: () => ({ id: "inc-1" }),
		useSearch: () => search,
		useNavigate: () => vi.fn(),
	}),
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="/">{children}</a>
	),
}));
vi.mock("@/lib/api/hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/api/hooks")>()),
	useTimeline: () => ({ data: [], isLoading: false }),
	useCreateTimelineEntry: () => ({ mutate: vi.fn(), isPending: false }),
	useInvestigationReadiness: () => ({ isReady: true, blockedReason: null }),
}));
vi.mock("@/components/investigation/useInvestigationRun", () => ({
	useInvestigationRun: () => ({ investigation: null, isActive: false }),
}));
vi.mock("@/components/incidents/ReopenDialog", () => ({
	ReopenDialog: () => null,
}));
vi.mock("@/components/incidents/ResolveDialog", () => ({
	ResolveDialog: () => null,
}));
// Stands in for the page: shows the run the record holds and keys its composer by run, as the real page does.
vi.mock("@/components/run/RunPage", () => ({
	RunPage: function RunPage() {
		const { investigationId, draft } = useIncidentRecord();
		return (
			<div>
				<span data-testid="run">{investigationId ?? "none"}</span>
				<span data-testid="draft">{String(draft)}</span>
				<input
					key={investigationId ?? "new"}
					data-testid="composer"
					aria-label="Message"
				/>
			</div>
		);
	},
}));

const run = (id: string, createdAt: string, kind = "report") => ({
	id,
	kind,
	status: "completed",
	createdAt,
});
const R1 = run("r1", "2026-10-01T10:00:00.000Z");
const R2 = run("r2", "2026-10-02T10:00:00.000Z");

let investigations: ReturnType<typeof run>[] = [];
const api = {
	"incidents.get": () => ({
		id: "inc-1",
		number: 7,
		title: "Checkout 502s",
		status: "investigating",
		investigations,
	}),
};

const text = (root: HTMLElement, id: string) =>
	root.querySelector(`[data-testid="${id}"]`)?.textContent;

async function until(check: () => boolean) {
	for (let i = 0; i < 100 && !check(); i++)
		await act(async () => {
			await new Promise((r) => setTimeout(r, 10));
		});
	if (!check()) throw new Error("the page did not settle");
}

async function open() {
	const Page = Route.options.component;
	if (!Page) throw new Error("Conversation page component is missing");
	const app = await renderWithApp(<Page />, { api });
	await until(() => text(app.container, "run") !== undefined);
	return app;
}

const reads = (app: Awaited<ReturnType<typeof open>>) =>
	app.calls.filter((c) => c === "incidents.get").length;

/** Refetches the incident and waits until the page has drawn the answer. */
async function refetch(app: Awaited<ReturnType<typeof open>>) {
	const before = reads(app);
	await act(async () => {
		await app.queryClient.invalidateQueries({ queryKey: incidentKeys.all() });
	});
	await until(() => reads(app) > before);
	await act(async () => {
		await new Promise((r) => setTimeout(r, 20));
	});
}

describe("incident conversation page", () => {
	beforeEach(() => {
		search = {};
		investigations = [];
	});

	it("opens on the latest report over a newer chat", async () => {
		investigations = [R1, run("c1", "2026-10-03T10:00:00.000Z", "chat")];
		const app = await open();
		expect(text(app.container, "run")).toBe("r1");
		expect(text(app.container, "draft")).toBe("false");
	});

	it("opens on the latest chat when no report exists", async () => {
		investigations = [
			run("c1", "2026-10-01T10:00:00.000Z", "chat"),
			run("c2", "2026-10-02T10:00:00.000Z", "chat"),
		];
		const app = await open();
		expect(text(app.container, "run")).toBe("c2");
	});

	it("opens a new conversation when the incident has no run", async () => {
		const app = await open();
		expect(text(app.container, "run")).toBe("none");
		expect(text(app.container, "draft")).toBe("true");
	});

	it("stays on its run and keeps the unsent text when a newer report arrives", async () => {
		investigations = [R1];
		const app = await open();
		const composer = app.container.querySelector<HTMLInputElement>(
			'[data-testid="composer"]',
		);
		if (!composer) throw new Error("composer missing");
		composer.value = "half-written reply";

		investigations = [R1, R2];
		await refetch(app);

		expect(text(app.container, "run")).toBe("r1");
		expect(
			app.container.querySelector<HTMLInputElement>('[data-testid="composer"]')
				?.value,
		).toBe("half-written reply");
	});

	it("shows the run named by ?thread= even when a newer one exists", async () => {
		search = { thread: "r2" };
		investigations = [R1, R2];
		const app = await open();
		expect(text(app.container, "run")).toBe("r2");
		expect(text(app.container, "draft")).toBe("false");
	});

	it("stays on the new conversation when a first run appears", async () => {
		const app = await open();

		investigations = [R1];
		await refetch(app);

		expect(text(app.container, "run")).toBe("none");
		expect(text(app.container, "draft")).toBe("true");
	});
});
