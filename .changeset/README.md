# Changesets

Every change that a user of `@laudrohq/sdk` can see needs a changeset. Run `pnpm changeset`, pick
patch, minor or major, and write one line for the changelog.

Maintainers run `pnpm version-packages` in the same pull request, so the merge publishes the new
version. A changeset that reaches `main` without a version bump gets a "Version packages" pull
request instead. GitHub does not start CI for that pull request by itself: close and reopen it.
