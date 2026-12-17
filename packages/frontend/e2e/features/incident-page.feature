# flows-v3.feature, @pr2: Incident page.
@pr2 @area:incidents
Feature: Incident page

  Background:
    Given a paired browser at 1440 px
    And INC-1 is Triggered with no run yet

  Scenario: One primary action on an incident with no run
    When I open INC-1
    Then the header offers "Resolve" in its menu, as no button of its own, and never "Investigate"
