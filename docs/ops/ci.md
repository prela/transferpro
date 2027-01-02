# CI and merge

`.github/workflows/ci.yml` is the app pipeline.

## What runs

| Event | `fast` and `slow` | `e2e-build`, `e2e`, `e2e-report` |
| --- | --- | --- |
| Pull request opened, synchronized, or reopened, without `ready-to-merge` | Run | Skipped |
| The `ready-to-merge` label is added | Run | Run on the head SHA |
| A later push to a pull request that already has `ready-to-merge` | Run | Run on the new head |
| Any other label is added | Every job skipped | Every job skipped |
| Push to `develop` | Run | Skipped |
| Push to `main` | Run | Run |

GitHub cannot filter a `labeled` event by label name, so adding any other label still queues `ci` and then skips every job. That run uses a separate concurrency group and does not cancel a run already in progress.

A new push to the same ref cancels the run already in progress.

Local `/conclude` still runs the full `pnpm test:e2e` before the push. That local run is unchanged.

## Merge

The reviewer adds `ready-to-merge` after QC passes, including on a Dependabot pull request.

If `e2e` is a required status check, GitHub counts a skipped job as passing. Before merge, the reviewer confirms that `e2e` succeeded on the pull request's head SHA on a run that executed e2e. A later skipped run from another label is not that proof.
