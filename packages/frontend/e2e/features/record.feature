@pr3 @area:thread
Feature: A thread reconnects

  Rule: Connection lost

    Background:
      Given a paired browser at 1440 px

    Scenario: Connection lost is visible, and nothing pretends to be live
      Given the API stops answering while I am on a live thread
      Then within 10 seconds a line at the top of the page reads "Connection lost, retrying. What you see is as of <time>"
      When the API answers again
      Then the line goes and the conversation shows what arrived meanwhile
