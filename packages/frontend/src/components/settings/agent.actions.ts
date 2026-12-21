// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ArrowUpCircle,
	KeyRound,
	LogOut,
	RefreshCw,
	Trash2,
	UserRoundCog,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

type AgentFacts =
	| "canUpdate"
	| "canSignOut"
	| "canChangeAccount"
	| "canUpdateAll"
	| "checking"
	| "nothingToCheck";

/**
 * An agent in Settings → Agents (#1180): its own CLI's lines, each staged in a fresh
 * terminal, and the list's Update all and Check all. A fact is on only while its line exists.
 */
export interface AgentCtx {
	update: () => void;
	signOut: () => void;
	changeAccount: () => void;
	updateAll: () => void;
	checkAll: () => void;
	/** An isolated instance's Check, or Add instance on the agent's page (#1398); `target` is what it acts on. */
	target?: string;
	checkInstance?: () => Promise<unknown>;
	addInstance?: () => Promise<unknown>;
	removeInstance?: () => Promise<unknown>;
	facts: Facts<AgentFacts>;
}

export const agentObject = defineObject<AgentCtx, AgentFacts>("agent");

export const agentUpdate = defineAction({
	id: "agent.update",
	label: "Update",
	icon: ArrowUpCircle,
	when: (f) => !!f.is?.canUpdate,
	run: (c) => c.update(),
});

export const agentChangeAccount = defineAction({
	id: "agent.changeAccount",
	label: "Change account",
	icon: UserRoundCog,
	when: (f) => !!f.is?.canChangeAccount,
	run: (c) => c.changeAccount(),
});

export const agentSignOut = defineAction({
	id: "agent.signOut",
	label: "Sign out",
	icon: LogOut,
	when: (f) => !!f.is?.canSignOut,
	run: (c) => c.signOut(),
});

export const agentUpdateAll = defineAction({
	id: "agent.updateAll",
	label: "Update all",
	icon: RefreshCw,
	when: (f) => !!f.is?.canUpdateAll,
	run: (c) => c.updateAll(),
});

export const agentCheckInstance = defineAction({
	id: "agent.checkInstance",
	label: "Check",
	icon: RefreshCw,
	placement: "form",
	target: (c) => c.target ?? "",
	run: (c) => c.checkInstance?.(),
});

export const agentAddInstance = defineAction({
	id: "agent.addInstance",
	label: "Add instance",
	icon: KeyRound,
	placement: "form",
	target: (c) => c.target ?? "",
	run: (c) => c.addInstance?.(),
});

/** Deletes an added login's sign-in and history; the server refuses while something uses it. */
export const agentRemoveInstance = defineAction({
	id: "agent.removeInstance",
	label: "Remove",
	icon: Trash2,
	placement: "form",
	target: (c) => c.target ?? "",
	run: (c) => c.removeInstance?.(),
});

/** Checks every installed agent that is on whose check runs isolated (#1180 §1.4). */
export const agentCheckAll = defineAction({
	id: "agent.checkAll",
	label: "Check all",
	icon: RefreshCw,
	disabled: (f) => !!f.is?.checking || !!f.is?.nothingToCheck,
	run: (c) => c.checkAll(),
});
