# Agents and permissions

## Agents

**Sign-ins carry their terms.** Each sign-in method records what its vendor's terms allow, with the quoted clause and a link. Before a run starts, the app checks those terms against who started it: a person, a schedule or something automatic. `pnpm agent:terms check` fails when a quoted clause has changed at the source.

**Isolated instances sign in on their own.** An agent instance can get its own home folder, apart from the user's everyday setup. The row says which host variables never reach it and which versions isolation holds for; others are refused.

**A health check starts the agent as a thread would.** It runs with the user's own setup and passes when the agent answers ACP. It never calls the model, so a pass doesn't prove a sign-in or that the provider is up.

**An agent that can't run says why.** An agent that isn't installed can't be chosen. One that turns out not to be signed in when a turn starts shows a sign-in prompt, and one that fails to start shows one error row with the cause; either way the message is kept ([faults](faults.md)). Every supported agent gives the same conversation, and one that can't do a part of it, such as reopening a session, says so.

**An agent copy PrismaLens installed changes only between runs.** Updates follow the vendor's newest release. The old copy stays for a rollback. An agent and its adapter change together when needed.

**Switching agent or model.** A message to a finished turn is a follow-up, and it can change the agent, model, effort or permission level. `follow-up-route.ts` picks how to continue: reopen the same agent's session, return to another agent's earlier session with what happened since, or hand off to a fresh one seeded with a summary. A handoff keeps the thread's permission level. A live turn takes messages but not a switch. The conversation notes a switch only when the agent, model or context changes, as a line divider.

## Permissions

**One vocabulary for permission.** Every agent gets the same four levels: Ask always, Auto-accept edits, Auto and Full access. Each launch row maps a level to the agent's own mode, with a fallback when the agent refuses it, or a config patch. An agent with no modes of its own has every permission request answered by PrismaLens; see [trust](#permissions) for what each level and the `Auto` reviewer allow.

**A permission level is a promise about what runs without asking.** The agent decides what it asks permission for; PrismaLens never adds an ask of its own, and can't stop what an agent doesn't ask about. A level picks the agent's own mode where it has one (see [agents](../internals/02_agents.md)) and answers the asks that arrive. Of the requests an agent sends: at Ask always, only reads pass without a card; at Auto-accept edits, file changes inside the thread's folders do too. At Auto, a reviewer passes what is safe and the rest waits for the person. At Full access, everything passes. The level comes from the thread, else its project, else the app's default, which is Full access.

**Auto is the agent's own reviewer.** PrismaLens doesn't judge what is safe; the agent's reviewer does, and what it won't pass waits for the person. An agent without a reviewer that PrismaLens can select doesn't offer Auto. At Auto, the agent can open a pull request for a branch already pushed in a thread repository, through the tool or with an explicit head on the command line.

**The agent's own settings apply underneath.** An allow or deny rule in the agent's own config files acts before PrismaLens hears of the action: what it allows runs at every level, and what it denies is refused at every level. PrismaLens neither writes those files nor copies their rules, and the thread says when they are in play. Levels don't cover code an agent loads from a repository and runs without asking, such as plugins, hooks and tool servers.

**PrismaLens keeps every "Always allow" itself.** It never passes "allow always" to an agent, so nothing is written into the agent's settings. A rule covers one exact action, in this project or in all projects, and holds whichever agent asks. An ask is settled by the first of these that applies: a rule for the thread, for the project, for all projects, then the level. Every rule, including one a schedule holds, is listed in one place and can be removed there.
