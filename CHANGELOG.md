# Changelog

All notable changes to [@bpmn-io/actions](https://github.com/bpmn-io/actions) are documented here. We use [semantic versioning](http://semver.org/) for releases.

## Unreleased

_**Note:** Yet to be released changes appear here._

## 1.2.0

* `FEAT`: add `sync-fork` action
* `FEAT`: add `sync-branches` action
* `FEAT`: `weekly-notes` follows up on the most recent weekly issue when not triggered by an `issues` event, i.e. `schedule` or `workflow_dispatch`
* `FIX`: `setup` does not fail when Chrome is not installed, i.e. on Linux ARM runners
* `DEPS`: update to `@actions/core@3.0.1`
* `DEPS`: update to `@actions/github@9.1.1`
* `DEPS`: update to `min-dash@5.1.0`
* `DEPS`: update to `semver@7.8.5`

## 1.1.0

* `FEAT`: skip `pull-request-quality` checks for allow-listed automation authors ([#52](https://github.com/bpmn-io/actions/pull/52))

## 1.0.0

* `FEAT`: version releases ([#49](https://github.com/bpmn-io/actions/pull/49), [#21](https://github.com/bpmn-io/actions/issues/21))
* `FEAT`: add `pull-request-quality` action ([#46](https://github.com/bpmn-io/actions/pull/46))
* `DOCS`: correct `weekly-issue` description
* `CHORE`: use `node@24`

## 0.1.1

* `FEAT`: output assigned roles from `weekly-notes` action (https://github.com/bpmn-io/actions/pull/23)
* `FEAT`: add issue to the output (https://github.com/bpmn-io/actions/pull/25)
* `FIX`: properly handle missing last assignee (https://github.com/bpmn-io/actions/issues/27)
* `FIX`: correct assignee computation (https://github.com/bpmn-io/actions/pull/24)

## 0.1.0

* `FEAT`: add support for `week-interval` in `weekly-notes` action ([#20](https://github.com/bpmn-io/actions/pull/20), [#16](https://github.com/bpmn-io/actions/pull/16), [#17](https://github.com/bpmn-io/actions/pull/17))
* `FIX`: correct end of year computation for `weekly-notes` action
* `CHORE`: run actions on Node 20

## ...

See `git log` for history.
