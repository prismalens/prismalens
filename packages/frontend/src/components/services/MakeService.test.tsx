// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { MakeService } from "./MakeService";

const create = vi.fn();
const link = vi.fn();
const pending = vi.hoisted(() => ({ create: false }));

vi.mock("@/lib/api/hooks/use-services-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-services-orpc")
	>()),
	useCreateService: () => ({
		mutateAsync: create,
		isPending: pending.create,
	}),
	useService: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/api/hooks/use-repositories-orpc")
	>()),
	useLinkRepository: () => ({ mutateAsync: link, isPending: false }),
}));

const REPO = "00000000-0000-4000-8000-000000000001";
const SERVICE = "00000000-0000-4000-8000-000000000002";

describe("MakeService (#1020)", () => {
	let host: HTMLDivElement;
	beforeEach(() => {
		create.mockReset();
		link.mockReset();
		pending.create = false;
	});

	const submit = async () => {
		const button = host.querySelector<HTMLButtonElement>(
			'[data-testid="make-service-submit"]',
		);
		await act(async () => {
			button?.click();
		});
	};

	it("retries only the link after a failed link, never a second service", async () => {
		create.mockResolvedValue({ id: SERVICE });
		link.mockRejectedValueOnce(new Error("link failed")).mockResolvedValue({});
		host = (
			await renderWithApp(
				<MakeService repositoryId={REPO} defaultName="shop" linked={[]} />,
			)
		).container;
		await submit();
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(
			"link failed",
		);
		await submit();
		expect(create).toHaveBeenCalledTimes(1);
		expect(link).toHaveBeenCalledTimes(2);
		expect(link).toHaveBeenLastCalledWith({ id: REPO, serviceId: SERVICE });
	});

	it("locks the name once the service exists, so the rule shown is the one linked", async () => {
		create.mockResolvedValue({ id: SERVICE });
		link.mockRejectedValueOnce(new Error("link failed"));
		host = (
			await renderWithApp(
				<MakeService repositoryId={REPO} defaultName="shop" linked={[]} />,
			)
		).container;
		await submit();
		const input = host.querySelector<HTMLInputElement>(
			'[data-testid="make-service-name"]',
		);
		expect(input?.readOnly).toBe(true);
		expect(host.textContent).toContain("service=shop");
	});
});

describe("MakeService name while creating (#1020)", () => {
	it("is read-only while the service is being created", async () => {
		pending.create = true;
		const { container } = await renderWithApp(
			<MakeService repositoryId={REPO} defaultName="shop" linked={[]} />,
		);
		expect(
			container.querySelector<HTMLInputElement>(
				'[data-testid="make-service-name"]',
			)?.readOnly,
		).toBe(true);
		pending.create = false;
	});
});

describe("MakeService onMade (#1239)", () => {
	it("calls onMade once with the linked service id after the link succeeds", async () => {
		create.mockReset();
		link.mockReset();
		create.mockResolvedValue({ id: SERVICE });
		let resolveLink: (linked: unknown) => void = () => {};
		link.mockReturnValue(
			new Promise((resolve) => {
				resolveLink = resolve;
			}),
		);
		const onMade = vi.fn();
		const { container } = await renderWithApp(
			<MakeService
				repositoryId={REPO}
				defaultName="shop"
				linked={[]}
				onMade={onMade}
			/>,
		);
		expect(onMade).not.toHaveBeenCalled();
		await act(async () => {
			container
				.querySelector<HTMLButtonElement>('[data-testid="make-service-submit"]')
				?.click();
		});
		expect(link).toHaveBeenCalledWith({ id: REPO, serviceId: SERVICE });
		expect(onMade).not.toHaveBeenCalled();
		await act(async () => {
			resolveLink({});
		});
		expect(onMade.mock.calls).toEqual([[SERVICE]]);
	});
});

describe("MakeService after an earlier attempt made the service (#1239)", () => {
	beforeEach(() => {
		create.mockReset();
		link.mockReset();
		pending.create = false;
	});

	const input = (host: HTMLElement) =>
		host.querySelector<HTMLInputElement>('[data-testid="make-service-name"]');
	const submit = async (host: HTMLElement) => {
		await act(async () => {
			host
				.querySelector<HTMLButtonElement>('[data-testid="make-service-submit"]')
				?.click();
		});
	};

	it("shows the made service's name and on submit only links it, never creates", async () => {
		link.mockResolvedValue({});
		const { container } = await renderWithApp(
			<MakeService
				repositoryId={REPO}
				defaultName="shop"
				linked={[]}
				created={{ id: "svc-1", name: "checkout-api" }}
			/>,
		);
		expect(input(container)?.value).toBe("checkout-api");
		await submit(container);
		expect(link.mock.calls).toEqual([[{ id: REPO, serviceId: "svc-1" }]]);
		expect(create).not.toHaveBeenCalled();
	});

	it("reports the made id and trimmed typed name once when the first link fails", async () => {
		create.mockResolvedValue({ id: SERVICE });
		link.mockRejectedValue(new Error("link failed"));
		const onCreated = vi.fn();
		const { container } = await renderWithApp(
			<MakeService
				repositoryId={REPO}
				defaultName="shop"
				linked={[]}
				onCreated={onCreated}
			/>,
		);
		const field = input(container);
		const setValue = Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set;
		await act(async () => {
			setValue?.call(field, "  checkout-api  ");
			field?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await submit(container);
		expect(container.querySelector('[role="alert"]')?.textContent).toBe(
			"link failed",
		);
		expect(onCreated.mock.calls).toEqual([
			[{ id: SERVICE, name: "checkout-api" }],
		]);
	});
});
