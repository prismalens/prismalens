# Agents and permissions

## Agents

**An agent is set up the person's way, and can be set up more than once.** Each agent has its own command, config folder, launch arguments, environment variables and display name. The person can add another instance of the same agent with different ones, such as a second account, and each instance signs in on its own. The person can turn an agent off, choose which of its models show and in what order, and add a model by name.

**An agent's options keep the agent's own names and choices.** Model, thinking level and speed each have one control, in the same place for every agent. PrismaLens finds them by the category the agent gives the option, and never renames, merges or invents a choice. Any other option an agent lists shows only once PrismaLens has a place for it. The value of every option shown is saved with the thread and applied again when the thread resumes. The permission level is the exception: it is the same four levels on every agent.

**A health check starts the agent as a thread would.** It runs with the user's own setup and passes when the agent answers ACP. It never calls the model, so a pass doesn't prove a sign-in or that the provider is up. It runs when the app starts, when the agent's settings open, and at a fixed interval.

**An agent that can't run says why.** An agent that isn't installed can't be chosen. One the person added by hand is listed even when its check fails, with the cause. One that turns out not to be signed in when a turn starts shows a sign-in prompt, and one that fails to start shows one error row with the cause; either way the message is kept ([faults](faults.md)). Every supported agent gives the same conversation, and one that can't do a part of it, such as reopening a session, says so.

**The person's own install runs first.** PrismaLens runs the agent program already on the machine: the path the person set, else the one found on the PATH. PrismaLens's own copy of an agent runs only when the person chooses it. PrismaLens offers one when the agent isn't installed, and the person can switch to it or back at any time.

**An agent copy PrismaLens installed changes only between runs.** Updates follow the vendor's newest release. The old copy stays for a rollback. An agent and its adapter change together when needed.

**Switching agent or model.** A message to a finished turn is a follow-up, and it can change the agent, model, effort or permission level. `follow-up-route.ts` picks how to continue: reopen the same agent's session, return to another agent's earlier session with what happened since, or hand off to a fresh one seeded with a summary. A switch keeps the thread's permission level where the new agent offers it. Where it doesn't, the thread takes the level a new thread would get, or the next narrower one the agent offers, and the divider says which. A live turn takes messages but not a switch. The conversation notes a switch only when the agent, model or context changes, as a line divider.

**A switch lands on settings that exist.** Switching to an agent the thread hasn't used takes the person's defaults for that agent, else the agent's own. Switching back to an agent the thread used before restores the model and options it last had in this thread. When a new model doesn't offer the option value in use, the model's own default applies; PrismaLens never guesses a nearest match.

## Permissions

**One vocabulary for permission.** Every agent gets the same four levels: Ask always, Auto-accept edits, Auto and Full access. Each launch row maps a level to the agent's own mode, with a fallback when the agent refuses it, or a config patch. An agent with no modes of its own has every permission request answered by PrismaLens; see [trust](#permissions) for what each level and the `Auto` reviewer allow.

**A permission level is a promise about what runs without asking.** The agent decides what it asks permission for; PrismaLens never adds an ask of its own, and can't stop what an agent doesn't ask about. A level picks the agent's own mode where it has one (see [agents](../internals/02_agents.md)) and answers the asks that arrive.

**What each level lets pass.** Of the requests an agent sends: at Ask always, only reads pass without a card; at Auto-accept edits, file changes inside the thread's folders do too. At Auto, a reviewer passes what is safe and the rest waits for the person. At Full access, everything passes.

**Nothing but the level decides what an agent may do unasked.** An action such as merging a pull request passes or waits by the thread's level, like any other request. No action has a gate of its own.

**Where the level comes from.** The level comes from the thread, else its project, else the app's default, which is Full access.

**The level shown is the mode the agent is really in, and only the person changes it.** The person changes it by picking a level, or by approving an agent's ask to switch. An agent that switches without asking is set back, and the thread says so. PrismaLens has no plan mode of its own and doesn't block an agent's: where an agent offers one, its ask to leave shows as a card like any other ask.

**Auto is the agent's own reviewer.** PrismaLens doesn't judge what is safe; the agent's reviewer does, and what it won't pass waits for the person. An agent without a reviewer that PrismaLens can select doesn't offer Auto. At Auto, the agent can open a pull request for a branch already pushed in a thread repository, through the tool or with an explicit head on the command line.

**The agent's own settings apply underneath.** An allow or deny rule in the agent's own config files acts before PrismaLens hears of the action: what it allows runs at every level, and what it denies is refused at every level. PrismaLens neither writes those files nor copies their rules, and the thread says when they are in play. Levels don't cover code an agent loads from a repository and runs without asking, such as plugins, hooks and tool servers.

**The agent keeps every "Always allow".** When an agent offers to remember a choice, its button says what the choice will cover, and PrismaLens shows that button as the agent worded it. The agent stores the choice and stops asking. PrismaLens keeps no rules of its own. A remembered choice holds for that agent, also outside PrismaLens, and is removed in the agent's own settings.
