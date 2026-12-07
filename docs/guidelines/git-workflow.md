# Git workflow

## Use a bare repo and one worktree per todo

```sh
scripts/setup-bare-clone.sh git@github.com:you/project.git ~/git
# -> ~/git/project.git/{main, feat-login, fix-crash, ...}
```

- `main/` is **read-only**. Never commit in it, and never reuse another todo's worktree.
- One worktree per todo, named after the branch with `/` replaced by `-`. Review worktrees: `pr-<number>-review`.
- A plain clone also works; `scripts/worktree-new.sh` creates sibling worktrees there too.
- Dependencies (`node_modules/`, `target/`) are per worktree: install in each.
- **MUST NOT `git stash`.** `refs/stash` is shared by every worktree. Commit `wip: ...` and squash later.

## Start

```sh
scripts/worktree-new.sh feat/b2a-login-form   # fetches origin/main, creates ../feat-b2a-login-form
```

## Branches

`<type>/<short-description>` in kebab-case. `type` is a Conventional Commit type: `feat fix docs refactor test perf build ci chore spike`. Include the todo ID when there is one: `feat/b2a-login-form`. Branches are short-lived. Rebase on `origin/main`; do not merge main in. Plans get their own `docs/<name>-plan` branch, so a plan lands before implementation.

## Commits

Conventional Commits: `type(scope): summary`. Summary is imperative, lowercase, no period, about 72 characters. Breaking changes use `!` or a `BREAKING CHANGE:` footer. The body explains **why**. Commits and PR descriptions carry no AI attribution lines (see `AGENTS.md`).

## Pull requests

- One PR per todo; one thing; under about 400 changed lines (the todo template's size L is the exception: split it if you can).
- When a todo's PR passes about 900 changed lines, its Chrome end-to-end tests go to their own PR, because a review of that size misses things and the tests can follow the code (owner's rule, 2026-12-07).
- The title is a Conventional Commit line: it becomes the squash commit.
- Description: Summary, what changed, sources and decisions, Test plan.
- Docs change in the same PR as the code.
- Claim a todo by opening the PR at once, with a first commit that moves the todo to `ongoing/` marked `[skip ci]`.

## Every PR gets two code reviews, plus readability and writing reviews

Draft all prose with the `/writing` skill. Prose means text a person reads, such as docs, PR descriptions and messages a program shows; commit messages are left out. A second code review reads the fixes, which can bring faults of their own. Review each PR in this order:

1. Run `/code-review high <PR#>` without `--comment`, so findings stay out of PR comments. Set `model: opus` and high effort on the reviewer subagents the skill starts.
2. Fix the findings in new commits; each message lists the findings it fixes and how. A regression test for a finding should fail on the code before the fix.
3. Run `/write-readable-code <PR#>` if the PR changes code, meaning any changed file other than Markdown prose.
   - Fix or explain each finding, in commits that leave behaviour unchanged and whose messages list findings and fixes.
   - Pass any possible bug it reports to the second code review.
   - Without the skill, review names, structure and comments by hand and say so in the PR description.
4. Run a second `/code-review`, so it reads every fix so far. Use `medium` if the first review confirmed more than 7 findings, otherwise `low`. A finding shown false does not count.
5. Fix the second review's findings the same way. No third review follows, except as step 6 says.
6. Run `/writing-review` on the prose the PR adds or changes, after the code is final. If a writing fix changed code, run one more `low` code review, then stop and list further findings in the PR description as follow-ups.

Reviewers look at correctness and safety first, then API surface, boundaries and tests; docs and style come last. Leave to tools what a tool can enforce.

### The owner asked for two code reviews and a writing review (2026-12-03)

- The owner's words, given without a question from us: "we'll make sure to user [sic] /writing for writing and add an additional review /writing-review for any copy add this in addition to the /code-review process that we have - one high (on opus), followed by one medium if there are more than 7 issues or low if there are less than 7 issues".
- Our reading (the owner may correct it): "copy" means all prose, and "issues" means confirmed findings. Exactly 7 findings call for `low`. Opus applies to the first review; the second may use any model. Leaving out commit messages, and ruling out a third review (step 5), are our additions.

### The owner added a readability review (2026-12-03)

- The owner's words, given without a question from us: "In the review process, we'll also add a /code-readability skill and add this to the global skills and add it to our review process".
- The owner then asked of the skill (2026-12-03): "This /code-readability skill should take best practices when writing code that's readable and add them on how to make the code readable".
- The owner renamed the skill three times (2026-12-03): "let's rename the skill to readablecode", "actually rename to /writereadablecode", then "rename the skill to be /write-readable-code".
- Our reading (the owner may correct it): the review covers PRs that change code, runs between the two code reviews, and its findings do not count toward the second review's level. The skill is global, so it lives outside this repository, and step 3 says what to do without it. What counts as code, how findings are fixed and recorded, and passing possible bugs to the second review are also our additions.

## Squash-merge with an explicit body

Squash-merge when CI is green and every finding is fixed or explained. Linear history.

```sh
gh pr merge <PR#> --squash --delete-branch --body "<summary of the change>"
```

**Always pass `--body`.** The default squash body lists every commit message, including the claim commit's `[skip ci]`, which would skip every workflow on `main`.

## Clean up

```sh
scripts/worktree-clean.sh feat/b2a-login-form   # refuses unless the PR is MERGED
```

`git worktree list` should show only live work.

## Releases

Add a changeset (`pnpm exec changeset`) to a PR that changes what a package ships. CI opens a "chore(release): version packages" PR from the changesets on `main` (see [CI and release](../agents/ci-and-release.md)); squash-merge it like any other PR, with `--body`.

After a version PR merges, merge nothing else until the release run completes: `gh run list --workflow release.yml --limit 1 --json status,conclusion`.
