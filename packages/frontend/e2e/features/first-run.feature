# flows-v3.feature, @pr2: First run.
# @reset-data: its Background empties the stack, so it runs alone after the rest (playwright.config.ts).
@pr2 @reset-data @area:onboarding
Feature: First run

  Background:
    Given a paired browser on a workspace with no incidents

  Scenario: Only the box
    When I open the app
    Then I see the Home question and the message box

  Scenario: No agent on this machine
    Given no coding agent is on PATH
    Then Home's agent chip says no agent is installed and opens Settings, Agents
    When I open an incident's Conversation
    Then the box reads "No coding agent on this machine" with the install line, and "Investigate" is withheld
