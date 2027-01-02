// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

"use no memo"; // Action state is read from outside React: compiled, a running control can stay idle or disabled.

import {
	type ComponentProps,
	type FormEvent,
	useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import type { ActionCtx, ActionId } from "@/lib/actions/actions";
import {
	admissionVersion,
	isPending,
	keptStep,
	type Outcome,
	subscribeAdmission,
} from "@/lib/actions/admission";
import {
	actionKey,
	actionPending,
	dispatchAction,
	runAction,
} from "@/lib/actions/registry";

/** True while this action runs on this target, from any entry point; re-renders when it settles. */
export function useActionPending<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
): boolean {
	useSyncExternalStore(subscribeAdmission, admissionVersion, admissionVersion);
	return actionPending(id, ctx);
}

/** True while `runOnTarget(id, target, …)` or the action itself runs on that target. */
export function useTargetPending(id: ActionId, target: string): boolean {
	useSyncExternalStore(subscribeAdmission, admissionVersion, admissionVersion);
	return isPending(`${id}|${target}`);
}

/** A button that runs a registered action: off and busy while that action runs on its target. */
export function ActionButton<Id extends ActionId>({
	action,
	ctx,
	disabled,
	...props
}: { action: Id; ctx: ActionCtx<Id> } & Omit<
	ComponentProps<typeof Button>,
	"onClick" | "type"
>) {
	const pending = useActionPending(action, ctx);
	return (
		<Button
			{...props}
			type="button"
			disabled={disabled || pending}
			aria-busy={pending || undefined}
			data-pending={pending || undefined}
			onClick={() => void runAction(action, ctx)}
		/>
	);
}

/**
 * A form's native submit (Enter or its submit button) as one more entry point of an action:
 * `settled` gets the outcome, so the form can show a failure; a duplicate submit sends nothing.
 * `kept(step)` reads a step an unfinished attempt kept, from any mount, again as runs settle.
 */
export function useActionForm<Id extends ActionId>(
	id: Id,
	ctx: ActionCtx<Id>,
	settled?: (o: Outcome | { status: "busy" }) => void,
): {
	onSubmit: (e: FormEvent) => void;
	pending: boolean;
	kept: (stepId: string) => unknown;
} {
	const pending = useActionPending(id, ctx);
	return {
		pending,
		kept: (stepId) => keptStep(actionKey(id, ctx), stepId),
		onSubmit: (e) => {
			e.preventDefault();
			const p = dispatchAction(id, ctx);
			if (p && settled) void p.then(settled);
		},
	};
}
