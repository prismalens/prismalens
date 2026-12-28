# flows-v3.feature, @pr1: Phone. Each scenario sets a 390 px viewport itself,
# so it holds on the desktop project too; the phone projects run it nightly.
@pr1 @responsive @area:core
Feature: Phone
  The doors are a strip; the list is the page; deep links have a way back.

  Background:
    Given a paired phone at 390 px

  Scenario: Landing
    When I open the app
    Then the top strip shows Menu and New as icons, and the menu holds Search and Settings, with no Home, Schedules or Projects row
    And Home is the page

  Scenario: Open a thread link without history
    Given a fresh phone tab opens a thread link
    Then the phone shows the linked thread

  Scenario: Home for a project on the phone
    When I open Home for a project
    Then Home fits the screen without sideways scrolling

  Scenario: Settings on the phone lands on its sections
    When I press Settings in the strip
    Then I see the list of sections; pressing one opens it, and Back returns to the list
