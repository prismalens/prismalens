// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Link } from "@tanstack/react-router";
import { Server } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useActionForm } from "@/components/kit/ActionButton";
import { keptStep } from "@/components/kit/admission";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLinkRepository } from "@/lib/api/hooks/use-repositories-orpc";
import {
	useCreateService,
	useService,
} from "@/lib/api/hooks/use-services-orpc";
import { getErrorMessage } from "@/lib/get-error-message";

/**
 * The service an unfinished `makeService.submit` on this project made, if any: a form that lost
 * its own state (a route change) shows it again, so a retry links it under its own name.
 */
function keptService(
	repositoryId: string,
): { id: string; name: string } | undefined {
	const v = keptStep(`makeService.submit|${repositoryId}`, "create") as
		| { serviceId?: unknown; name?: unknown }
		| undefined;
	return typeof v?.serviceId === "string" && typeof v.name === "string"
		? { id: v.serviceId, name: v.name }
		: undefined;
}

/**
 * Make it a service: a name only, the project's by default. Alerts reach it by the
 * existing `service=<name>` label rule, shown read-only (#1020, OBJ-007).
 */
export function MakeService({
	repositoryId,
	defaultName,
	linked,
	onMade,
	created,
	onCreated,
	inline = false,
}: {
	repositoryId: string;
	defaultName: string;
	linked: string[];
	/** The service exists and the project is linked to it. */
	onMade?: (serviceId: string) => void;
	/** A service an earlier attempt made but did not link, kept by the caller across a close, with its name. */
	created?: { id: string; name: string };
	onCreated?: (made: { id: string; name: string }) => void;
	/** Opened from a row's own Make it a service button: no heading, the name takes focus. */
	inline?: boolean;
}) {
	const create = useCreateService();
	const link = useLinkRepository();
	const service = useService(linked[0] ?? "");
	// The service made by an attempt whose link failed, from the caller or from admission:
	// a retry links it under its own name, never makes another.
	const [kept] = useState(() => created ?? keptService(repositoryId));
	const [name, setName] = useState(kept?.name ?? defaultName);
	const [error, setError] = useState<string | null>(null);
	const [made, setMade] = useState<string | null>(kept?.id ?? null);
	const n = name.trim();
	const form = useActionForm(
		"makeService.submit",
		{
			repositoryId,
			name: n,
			made,
			create: async (typed) => {
				const s = await create.mutateAsync({ name: typed });
				setMade(s.id);
				onCreated?.({ id: s.id, name: typed });
				return s;
			},
			link: (serviceId) => link.mutateAsync({ id: repositoryId, serviceId }),
			facts: {},
		},
		(o) => {
			if (o.status === "done") onMade?.(o.value as string);
			else if (o.status === "failed") setError(getErrorMessage(o.error));
		},
	);
	const first = linked[0];
	if (first) {
		const serviceName = service.data?.name;
		return (
			<section
				aria-label="Service"
				className="grid gap-1"
				data-testid="project-service"
			>
				<span className="flex items-center gap-2 text-body text-text-2">
					<Server className="size-4 shrink-0 text-text-3" aria-hidden />
					<Link
						to="/services/$id"
						params={{ id: first }}
						className="text-text-1 hover:underline"
					>
						Open service
					</Link>
				</span>
				{serviceName && (
					<p
						className="ml-6 font-mono text-meta text-text-3"
						data-testid="project-service-rule"
					>
						service={serviceName}
					</p>
				)}
			</section>
		);
	}
	const onMake = (e: FormEvent) => {
		if (!n) {
			e.preventDefault();
			return;
		}
		setError(null);
		form.onSubmit(e);
	};
	return (
		<section
			aria-label="Make it a service"
			className="grid gap-2"
			data-testid="make-service"
		>
			{!inline && (
				<h2 className="ml-1 text-heading text-text-2">Make it a service</h2>
			)}
			<form onSubmit={onMake} className="flex gap-2">
				<Input
					value={name}
					onChange={(e) => setName(e.target.value)}
					readOnly={create.isPending || !!made}
					aria-label="Service name"
					autoFocus={inline}
					data-testid="make-service-name"
				/>
				<Button
					type="submit"
					variant="secondary"
					disabled={!name.trim() || form.pending}
					data-testid="make-service-submit"
				>
					Make service
				</Button>
			</form>
			<p
				className="ml-1 text-meta text-text-3"
				data-testid="make-service-label"
			>
				Alerts labelled{" "}
				<span className="font-mono text-text-2">
					service={name.trim() || defaultName}
				</span>{" "}
				open incidents here.
			</p>
			{error && (
				<p className="ml-1 text-meta text-danger" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
