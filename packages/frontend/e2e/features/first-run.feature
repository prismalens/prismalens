# flows-v3.feature, @pr2: First run.
# @reset-data: its Background empties the stack, so it runs alone after the rest (playwright.config.ts).
@pr2 @reset-data @area:onboarding
Feature: First run

  Background:
    Given a paired browser on a workspace with no incidents

  Scenario: Only the box
    When I open the board
    Then I see one question and the box, and no column headings, filter, time window or counts
    And the header offers "Log incident", the way to log the first one by hand

  Scenario: Unfinished steps stay visible after the first incident
    Given a coding agent is on PATH and no service names its code
    When I open a case with a stored alert
    Then the inbox shows the row and one line above Needs you reading "One setup step left" with "Link code"
    When I add a service with a folder
    Then the line goes

  Scenario: No agent on this machine
    Given no coding agent is on PATH
    Then Home's agent chip says no agent is installed and opens Settings, Agents
    When I open an incident's Conversation
    Then the box reads "No coding agent on this machine" with the install line, and "Investigate" is withheld
