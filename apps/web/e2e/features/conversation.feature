@pr3 @area:thread
Feature: Messages and permissions
  Rule: Conversation

    Background:
      Given a paired browser at 1440 px and a thread is running

    Scenario: Tool calls read as commands and nothing scrolls sideways
      When I expand "Ran 8 commands"
      Then each row shows the command or path that ran, such as "git show e87ad72" or "books.py" in "repo/api/routes"
      And no row shows "bash({" or "read({})"
      And the run's workspace path appears as "repo/"
      And a refused call reads "Not run:" followed by a plain reason
      And neither the page nor the transcript scrolls sideways at 1440, 1024 or 390 px

    Scenario: Agent prose is rendered, only here
      Given the agent wrote "**Alert:** `test block`" and a "### Findings" heading
      Then I see bold "Alert:", inline code "test block" and a heading "Findings"

    Scenario: Enter queues, Send now is explicit, Stop is a word
      When I type "Stop reading tests" and press Enter
      Then my message shows as "You" with "Delivered at the next pause", and the agent answers it after its current step
      When I type "Only the 14:02 deploy" and press "Send now"
      Then the agent's current step ends and my message is answered next
      And the box offers a button named "Stop" while the agent works, and no key names anywhere on screen

  Rule: Two devices

    Scenario: A message from the phone, Stop from the laptop
      Given the laptop and phone show the same working thread
      When I send "Check the deploy diff" from the phone
      Then the laptop shows the message as "You" within 2 seconds
      When I press Stop on the laptop
      Then the phone's status line reads "Stopped by you" and its box reads "Reply"

  Rule: Ask
    PrismaLens answers an ask by the run's permission level: at Ask always it waits for you.

    Background:
      Given a paired browser at 1440 px

    Scenario: An ask waits for you: Approve
      Given a thread waits for approval
      Then the transcript says "Asked for approval" where it was asked, and the card holds the answer
      And the card names "Write pl-ask-probe.txt"
      And the card shows the line "probe" it adds
      When I click "Allow once"
      Then the card reads "You approved it"
      And the ask leaves the dock
      And the thread completes

    Scenario: An ask waits for you: Deny
      Given a thread waits for approval
      Then the transcript says "Asked for approval" where it was asked, and the card holds the answer
      And the card names "Write pl-ask-probe.txt"
      When I click "Deny"
      Then the card reads "You denied it"
      And the ask leaves the dock
      And the thread completes

    Scenario: A message typed while an ask waits is sent once the ask is answered
      Given a thread waits for approval
      When I send a message while the ask is open
      Then the message waits, and the ask still holds its answer
      When I click "Allow once"
      Then the message goes into the conversation and is answered

    Scenario: Auto-accept edits approves the write
      Given a thread asks to edit at "Auto-accept edits"
      Then the decision is "approved" for "Write pl-ask-probe.txt"
      And the thread completes

    Scenario: An agent's mode-switch request waits for you
      Given a thread requests a mode switch
      When I click "Allow once"
      Then the permission control names the mode "Plan"
      And the thread completes


