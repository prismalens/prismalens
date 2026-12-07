// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AnswerAskResult,
	ThreadRow,
	ThreadUnit,
} from "@prismalens/contracts";
import { act, type ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { renderWithApp } from "@/test/render";
import { PhoneHome } from "./PhoneHome";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({
		to,
		params,
		search,
		...props
	}: ComponentProps<"a"> & {
		to: string;
		params?: { id?: string };
		search?: unknown;
	}) => <a {...props} href={to.replace("$id", params?.id ?? "")} />,
}));
vi.mock("@/components/shell/PageHeader", () => ({ PageHeader: () => null }));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadRows: () => ({ units, isLoading: false }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: true }),
}));

const THREAD = "00000000-0000-4000-8000-000000000001";
const ASK = "00000000-0000-4000-8000-000000000002";
const entry: RowAskEntry = {
	ended: false,
	accessLevel: "supervised",
	ask: {
		kind: "permission",
		source: { kind: "agent" },
		requiresHost: false,
		threadId: THREAD,
		askId: ASK,
		title: "Approve the migration",
		openedAt: "2026-11-12T10:00:00.000Z",
	},
};

const row = (
	id: string,
	title: string,
	at: string,
	status: "working" | "approval",
) =>
	({
		id,
		title,
		status: "running",
		kind: "chat",
		state: { status },
		lastActivityAt: at,
	}) as ThreadRow;
const units: ThreadUnit[] = [
	{
		section: "active",
		incident: null,
		threads: [
			row(THREAD, "Run the migration", entry.ask.openedAt, "approval"),
			...Array.from({ length: 15 }, (_, i) =>
				row(
					`newer-${i}`,
					`Newer thread ${i}`,
					"2026-11-12T11:00:00.000Z",
					"working",
				),
			),
		],
	},
];

it("keeps sending and approved feedback visible as the answered row moves below 15 newer working threads", async () => {
	let approve = () => {};
	const reply = new Promise<AnswerAskResult>((resolve) => {
		approve = () => resolve({ outcome: "approved" });
	});
	const answer = vi.fn(() => reply);
	const { container } = await renderWithApp(<PhoneHome />, {
		api: {
			"threads.asks": { asks: [entry] },
			"investigations.answerAsk": answer,
		},
	});
	const feedback = () =>
		container.querySelector('[data-testid="phone-answer"][data-phase]');
	const rows = (section: string) => [
		...container.querySelectorAll(
			`[aria-label="${section}"] [data-testid="phone-home-row"]`,
		),
	];
	const button = await vi.waitFor(() => {
		const node = container.querySelector<HTMLButtonElement>(
			'[data-testid="phone-answer-approve"]',
		);
		expect(node?.textContent).toBe("Approve");
		return node;
	});
	expect(rows("Needs you").map((node) => node.getAttribute("href"))).toEqual([
		`/threads/${THREAD}`,
	]);
	expect(rows("Other threads")).toHaveLength(15);
	await act(async () => button?.click());
	await vi.waitFor(() => {
		expect(rows("Needs you")).toHaveLength(0);
		expect(rows("Other threads")).toHaveLength(16);
		expect(rows("Other threads").at(-1)?.getAttribute("href")).toBe(
			`/threads/${THREAD}`,
		);
		expect(rows("Other threads").at(-1)?.getAttribute("data-status")).toBe(
			"working",
		);
		expect(feedback()?.getAttribute("data-phase")).toBe("sending");
	});
	expect(answer).toHaveBeenCalledExactlyOnceWith({
		params: { id: THREAD, askId: ASK },
		query: {},
		body: {
			answer: { kind: "permission", decision: "approve", scope: "once" },
		},
	});
	await act(async () => approve());
	await vi.waitFor(() => {
		expect(feedback()?.getAttribute("data-phase")).toBe("delivered");
		expect(feedback()?.textContent).toBe("Approved");
	});
});
