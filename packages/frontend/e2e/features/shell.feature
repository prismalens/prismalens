@pr1 @area:core
Feature: Shell and Back
  The sidebar's doors, always lit where you are; one way back from every
  leaf, and it goes to where you came from.

  Background:
    Given a paired browser at 1440 px

  Scenario: The sidebar keeps the thread list across Home and Triggers
    Given I start a chat for the thread list
    When I open the app
    Then the sidebar shows the threads with Search, New thread and Settings as icons and no Projects or Triggers door
    And the sidebar lists my chat
    When I open Triggers
    Then Triggers is current, the page offers schedules, and the sidebar keeps the threads

  Scenario: Settings creates nothing
    When I open the app
    And I open Settings
    Then no button on the page creates anything

  Scenario: Settings keeps the app's sidebar and Back returns to where I was
    Given I am on my chat
    When I open Settings
    Then the page lists the settings sections beside the app's own sidebar
    When I press "Back"
    Then I am on my chat
    When I open Settings and press Escape
    Then I am on my chat

  Scenario: Shortcuts live in tooltips and the help sheet
    When I hover Search in the sidebar
    Then the tooltip shows its shortcut
    When I press "?"
    Then a sheet lists the shortcuts
    And no screen shows a line of key names

  Scenario: Settings opened by a deep link keeps the way home
    Given a fresh tab opens Settings, Devices
    When I open New from the sidebar
    Then I am on Home
