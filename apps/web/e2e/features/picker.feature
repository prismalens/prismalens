# flows-v3.feature, @pr2: Agent and model picker.
# #673 w7's rail is back: Starred, one tile per agent that can run, Add agent; the list
# beside it holds the shown tile's models under their providers.
@pr2 @area:thread/composer
Feature: Agent and model picker

  Scenario: Each agent is a tile on the rail, with Starred first
    Given OpenCode, Claude Code and Codex are installed and Grok Build is not
    When I open the picker in Settings, Models
    Then the rail has Starred, a tile per installed agent and Add agent, and none for Grok Build
    And OpenCode's tile shows its models by their own names, no Default row, each named once
    When I type "sonnet" in the search
    Then only models matching "sonnet" remain
    When I star "Claude Sonnet 5.5"
    Then it is listed under Starred and first on OpenCode's tile on the next open

  Scenario: The box's control follows what the agent supports
    When I pick Codex and open a new run's draft
    Then the effort reads Codex's default "Medium", and its panel offers only "Low, Medium, High"
    And the model chip's list is the one Codex offers, with no "List its models"
    When I pick Claude Code and open a new run's draft
    Then the control names no effort, and its panel says "Set by Claude Code"
    And every agent's panel has the same four permission levels in place, the one a run takes pressed

  Scenario: The panel keeps a permission level the agent lacks in its place and dims it
    When I pick Codex and open a new run's draft
    Then the permission is "Full access"
    When I open the permission part
    Then "Full access" is pressed and only "Auto-accept edits" can't be picked

  Scenario: A chip changes only this run, never Settings
    Given OpenCode and Codex are checked and Settings names OpenCode
    When on a new run's draft I pick Codex's "GPT-5.6" and "High" effort in the box
    Then Settings still names OpenCode, with no model or effort for Codex
    When I send a message from the box
    Then the run asks for Codex, "gpt-5.6" and "high", and keeps them on the run

  Scenario: One model has one name, and a training tier says so
    Given OpenCode offers "Claude Sonnet 5.5" and "DeepSeek V4.1 Flash (free)"
    When I choose "Claude Sonnet 5.5"
    Then the picker's chip, the Settings row and the box on Home all read "Claude Sonnet 5.5"
    And "DeepSeek V4.1 Flash (free)" carries the warning "Trains on your prompts" and the picker ticks one model by its name, with no Default row

  Scenario: Rows carry their maker's mark, each tile holds its agent's models, Starred holds favourites across agents
    Then every row on an agent's tile carries a mark, and each tile shows only its agent's models
    When I open the picker with a model starred on OpenCode and on Claude Code
    Then both are on the Starred tile, each with its agent's mark
