# flows-v3.feature, @pr2: Sources (#848).
@pr2 @area:settings
Feature: Sources

  Scenario: Adding an Alertmanager connection
    When I press "Add source"
    Then the kinds offered include "Alertmanager" and "Prometheus"
    When I choose Alertmanager, enter "http://127.0.0.1:9093" and "Lab Alertmanager", test it and save
    Then a row "Lab Alertmanager" appears in Sources with its address and a state word
    And there is no "Connections" section in Settings
