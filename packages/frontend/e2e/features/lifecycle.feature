# flows-v3.feature, @pr2: Resolve, reopen, refire.
@pr2 @area:incidents
Feature: Resolve, reopen, refire

  Scenario: Resolve is one step and warns about firing alerts
    Given INC-1 is Acknowledged with one alert still firing
    When I press "Resolve" in the band
    Then the dialog says 1 alert is still firing and that a refire opens a new incident naming this one
    And "Cause" is prefilled with the report's answer in the normal text colour, labelled "from the report, edit if wrong", and "Category" is prefilled from the report
    When I press "Resolve"
    Then the band reads "Resolved" with "Reopen" as its action
    And the summary shows "Cause" with the text and an "Edit" control
    And the alert reads resolved with the incident

  Scenario: Alerts cleared is not Resolved
    Given INC-1 is Acknowledged
    When the stored alert clears
    Then the header reads "Alerts cleared" and its menu offers "Resolve"

  Scenario: Reopen keeps the old cause
    Given INC-1 is Resolved with a cause
    When I press "Reopen" and confirm
    Then the reopened incident offers Resolve
    When I start a run from the box
    Then the sidebar lists the working run on INC-1

  # #673 w37: incidents spanning several services.
  Scenario: Merge one incident into another across two services
    Given INC-1 on one service and INC-2 on another, both open
    When I pick "Merge into…" in INC-2's band menu, choose INC-1 and confirm
    Then I am on INC-1, it carries both alerts, and its Timeline reads "Merged INC-2: 1 alert from Orders API"
    And INC-2 names its merge target and offers neither Reopen nor Merge
