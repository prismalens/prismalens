@pr1 @area:core
Feature: Shell and Back
  The sidebar's doors, always lit where you are; one way back from every
  leaf, and it goes to where you came from.

  Background:
    Given a paired browser at 1440 px

  Scenario: Home lists the threads and Schedules takes the whole window
    Given I start a chat for the thread list
    When I open the app
    Then the sidebar shows the threads with Search, New thread and Settings as icons and no Projects or Schedules door
    And the sidebar lists my chat
    When I open Schedules
    Then Schedules is current, the page offers a new schedule, and the sidebar is put away

  Scenario: Settings creates nothing
    When I open the app
    And I open Settings
    Then no button on the page creates anything

  Scenario: Settings takes the whole window and Back returns to where I was
    Given I am on my chat
    When I open Settings
    Then the settings pages are the only list beside the page
    When I press "Back"
    Then I am on my chat
    When I open Settings and press Escape
    Then I am on my chat

  Scenario: Shortcuts live in tooltips and the help sheet
    When I hover Search in the sidebar
    Then the tooltip shows its shortcut
    When I open Settings
    And I press "?"
    Then a sheet lists the shortcuts
    And no screen shows a line of key names

  Scenario: Settings opened by a deep link keeps the way home
    Given a fresh tab opens Settings, Devices
    When I press "Back"
    Then I am on Home
