@area:core
Feature: Live updates
  The board shows what happens while it is open; nobody reloads to find out.

  Scenario: A new incident appears without a reload
    Given the Inbox is open
    When another client opens the incident "BoardLiveArrival"
    Then an incident for "BoardLiveArrival" appears within 5 seconds without a reload
