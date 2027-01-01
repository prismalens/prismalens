# Sub-agents

**A sub-agent is not a thread.** It is a helper an agent starts inside its own session, and it can start helpers too, to any depth. The thread it runs in owns it: its state, questions and results show there, and that is where you answer. It takes no messages, because an agent lets us stop its sub-agent at most, never write to it. A thread an agent starts is different: it has its own session, takes messages and can outlive its starter's turn. Every sub-agent is stored with the one that started it, so none is lost when only part of a conversation is loaded.
