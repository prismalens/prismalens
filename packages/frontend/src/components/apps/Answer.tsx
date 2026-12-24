// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The answer to an app that asks to connect: its limits, then Refuse or Allow. */
import type {
	ToolClientLimits,
	ToolClientRequest,
} from "@prismalens/contracts";
import { useId, useRef, useState } from "react";
import { MutationError } from "@/components/shared/MutationError";
import { Ring } from "@/components/shared/Ring";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	useAllowToolClient,
	useRefuseToolClient,
} from "@/lib/api/hooks/use-tool-clients-orpc";
import { cn } from "@/lib/utils";
import { answerError } from "./app-text";
import { LimitGrid, type ProjectList } from "./Limits";

/** A request can appear under a moving pointer, so its first moment takes no press. */
const ARMED_AFTER_MS = 500;

export function AnswerForm({
	request,
	list,
	page = false,
	busy,
	error,
	onAllow,
	onRefuse,
}: {
	request: ToolClientRequest;
	list: ProjectList;
	/** On the sign-in page: the limits stack, and that browser needs no code. */
	page?: boolean;
	busy: "allow" | "refuse" | null;
	error: Error | null;
	onAllow: (limits: ToolClientLimits, code: string | undefined) => void;
	onRefuse: () => void;
}) {
	const id = useId();
	const since = useRef(performance.now());
	const [limits, setLimits] = useState(request.limits);
	const [code, setCode] = useState("");
	const needsCode = request.needsCode && !page;
	const armed = (act: () => void) => () => {
		if (!busy && performance.now() - since.current > ARMED_AFTER_MS) act();
	};
	return (
		<div
			className={cn("flex flex-col gap-3", page ? "" : "pb-2 sm:pl-11")}
			data-testid="app-answer"
		>
			<LimitGrid
				name={request.name}
				value={limits}
				onChange={setLimits}
				list={list}
				stacked={page}
				disabled={!!busy}
			/>
			{request.nameInUse && (
				<p
					className="flex items-center gap-2 text-body text-text-1"
					data-testid="app-name-in-use"
				>
					<span
						aria-hidden
						className="h-3 w-[3px] shrink-0 rounded-full bg-warn"
					/>
					You already have a {request.name} connected.
				</p>
			)}
			<MutationError error={answerError(error, page)} />
			<div className="flex flex-wrap items-center justify-end gap-2">
				{needsCode && (
					<div className="mr-auto flex items-center gap-2">
						<label htmlFor={`${id}-code`} className="text-meta text-text-2">
							Code on the sign-in page
						</label>
						<Input
							id={`${id}-code`}
							value={code}
							inputMode="numeric"
							autoComplete="off"
							placeholder="6 digits"
							className="h-8 w-24 font-mono tabular-nums"
							onChange={(e) =>
								setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
							}
							data-testid="app-code"
						/>
					</div>
				)}
				<div className="flex shrink-0 items-center gap-2">
					<Button
						variant="secondary"
						aria-disabled={!!busy || undefined}
						aria-label={`Refuse ${request.name}`}
						onClick={armed(onRefuse)}
						data-testid="app-refuse"
					>
						{busy === "refuse" ? "Refusing" : "Refuse"}
					</Button>
					<Button
						variant="primary"
						aria-disabled={!!busy || undefined}
						aria-label={`Allow ${request.name}`}
						disabled={needsCode && code.length < 6}
						onClick={armed(() => onAllow(limits, needsCode ? code : undefined))}
						data-testid="app-allow"
					>
						{busy === "allow" ? "Allowing" : "Allow"}
					</Button>
				</div>
			</div>
		</div>
	);
}

/** Answered, but the app has not collected its sign-in yet. */
export function AllowedLine({ page }: { page?: boolean }) {
	return (
		<p
			role="status"
			className={cn(
				"flex items-center gap-2 text-body text-text-2",
				page ? "" : "pb-2 sm:pl-11",
			)}
			data-testid="app-allowed"
		>
			<Ring />
			Allowed. Waiting for the app to finish.
		</p>
	);
}

export function Answer({
	request,
	list,
	page,
	onSettled,
}: {
	request: ToolClientRequest;
	list: ProjectList;
	page?: boolean;
	onSettled?: () => void;
}) {
	const allow = useAllowToolClient();
	const refuse = useRefuseToolClient();
	if (request.state === "allowed") return <AllowedLine page={page} />;
	return (
		<AnswerForm
			request={request}
			list={list}
			page={page}
			busy={allow.isPending ? "allow" : refuse.isPending ? "refuse" : null}
			error={allow.error ?? refuse.error}
			onAllow={(limits, code) => {
				refuse.reset();
				allow.mutate({ id: request.id, limits, code }, { onSettled });
			}}
			onRefuse={() => {
				allow.reset();
				refuse.mutate({ id: request.id }, { onSettled });
			}}
		/>
	);
}
