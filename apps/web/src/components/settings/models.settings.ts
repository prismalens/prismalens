// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const modelsNewThread = define.setting({
	id: "models.newThread",
	page: "models",
	anchor: "harness-run-row",
	label: "New thread",
	sentence: "The agent and model a thread you start takes.",
	also: "model default agent next run",
	description:
		"The agent a thread you start runs on. Auto picks the first agent that can run.",
	default: { value: "auto" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "harness" },
	sensitivity: "read",
	env: "PRISMALENS_HARNESS",
});

export const modelsThreadTitles = define.setting({
	id: "models.threadTitles",
	page: "models",
	anchor: "models-titles",
	label: "Thread titles",
	sentence: "The small model that names each new thread, its length and style.",
	also: "title name rename untitled",
	nav: true,
});

export const modelsOrganizer = define.setting({
	id: "models.organizer",
	page: "models",
	anchor: "models-use-organizer",
	label: "Organizer",
	sentence:
		"The thread you start organizes the threads its agent starts, so it runs on New thread.",
	also: "model",
	nav: true,
});

export const modelsDelegate = define.setting({
	id: "models.delegate",
	page: "models",
	anchor: "models-use-delegate",
	label: "Delegate",
	sentence: "Threads an agent starts; an agent may still name its own.",
	also: "model child sub thread",
	description:
		"The agent and model for threads an agent starts. Unset follows the parent thread; the agent may still name its own.",
	default: { follows: "the parent thread" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "useDefaults.delegate" },
	sensitivity: "read",
});

export const modelsEffort = define.setting({
	id: "models.effort",
	page: "models",
	anchor: "harness-effort",
	label: "Effort",
	sentence: "How hard the agent thinks.",
	also: "reasoning thinking",
	description:
		"How hard each agent thinks, from the values the agent offers; higher effort costs more tokens and time. Kept per agent; unset uses the agent's own.",
	default: { follows: "the agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "efforts" },
	sensitivity: "read",
});

export const modelsAuto = define.setting({
	id: "models.auto",
	page: "models",
	anchor: "harness-auto-row",
	label: "Auto",
	sentence: "Picks the first agent that can run.",
	nav: true,
});

export const modelsModel = define.setting({
	id: "models.model",
	page: "models",
	label: "Default per agent",
	sentence: "The model each agent uses for a thread you start.",
	also: "model default",
	description:
		"Kept per agent, in that agent's own id format. Unset uses the agent's own default model.",
	default: { follows: "the agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "models" },
	sensitivity: "read",
});

export const modelsFavourites = define.setting({
	id: "models.favourites",
	page: "models",
	label: "Favourites",
	sentence: "Models pinned to the top of the picker.",
	also: "favourite pin star",
	description: "Models pinned to the top of the model picker, across agents.",
	default: { follows: "none" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "favourites" },
	sensitivity: "read",
});

export const modelsCustomModels = define.setting({
	id: "models.customModels",
	page: "models",
	label: "Added to the picker",
	sentence: "Model ids you added beside the agent's own list.",
	also: "custom model add",
	description:
		"Model ids you added per agent, shown in the picker beside the agent's own list.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "customModels" },
	sensitivity: "read",
});

export const modelsHiddenModels = define.setting({
	id: "models.hiddenModels",
	page: "models",
	label: "Hidden from the picker",
	sentence: "Models left out of the picker.",
	also: "hide model",
	description:
		"Models left out of the picker per agent; a model the agent adds later still shows.",
	default: { follows: "none" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "hiddenModels" },
	sensitivity: "read",
});

export const modelsModelOrder = define.setting({
	id: "models.modelOrder",
	page: "models",
	label: "Picker order",
	sentence: "Your order of an agent's models in the picker.",
	also: "order sort model",
	description:
		"Your order of each agent's models; models you have not placed follow in the agent's order.",
	default: { follows: "the agent's own" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "modelOrder" },
	sensitivity: "read",
});

export const modelsTitlesEnabled = define.setting({
	id: "models.titlesEnabled",
	page: "models",
	label: "Name new threads",
	sentence: "A small model names each new thread.",
	also: "title name",
	description:
		"A small model on the thread's own agent writes each new thread's title, at that agent's token cost. Off keeps the first words of your message.",
	default: { value: true },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.enabled" },
	sensitivity: "read",
});

export const modelsTitlesModel = define.setting({
	id: "models.titlesModel",
	page: "models",
	label: "Title writer",
	sentence: "The model that names threads on each agent.",
	also: "title model",
	description:
		"The model that writes titles, per agent. Unset is the agent's naming model, else its smallest listed one; an agent that lists neither writes no title.",
	default: { follows: "the agent's naming model" },
	scope: "agent",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.models" },
	sensitivity: "read",
});

export const modelsTitlesMaxLength = define.setting({
	id: "models.titlesMaxLength",
	page: "models",
	label: "Title length",
	sentence: "The longest title, in characters.",
	also: "title length",
	description: "The longest generated title in characters, 20 to 80.",
	default: { value: 50 },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.maxLength" },
	sensitivity: "read",
});

export const modelsTitlesStyle = define.setting({
	id: "models.titlesStyle",
	page: "models",
	label: "Title style",
	sentence: "How titles read.",
	also: "title style",
	description:
		"Sentence reads like a sentence; Verb first starts with the action.",
	default: { value: "sentence" },
	scope: "server",
	store: { kind: "settings", key: "HARNESS", path: "threadTitles.style" },
	sensitivity: "read",
});
