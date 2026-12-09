#!/usr/bin/env bash
# Takes Open Family Directory's latest changes into a family's copy. Run by .github/workflows/sync-upstream.yml.
#
# Needs: UPSTREAM (the upstream repository's URL), BASE (this copy's default branch), AUTO_MERGE ("true" to merge
# clean updates straight in), and `gh` signed in (GH_TOKEN). Runs in a full clone of the copy, on BASE.
#
# A copy made with Vercel's "Deploy" button starts as a single commit with no history in common with upstream, so
# the first run looks for the upstream commit whose files are exactly the copy's first commit, and records it as a
# parent of a new commit that changes no file. From then on, updates merge like any other branch.
set -euo pipefail

: "${UPSTREAM:?}" "${BASE:?}"
AUTO_MERGE="${AUTO_MERGE:-}"

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git fetch --no-tags "$UPSTREAM" main:upstream-main

issue() { # title, body: open an issue unless one with this title is open
  if [ -z "$(gh issue list --state open --search "in:title \"$1\"" --json number --jq '.[0].number // empty')" ]; then
    gh issue create --title "$1" --body "$2"
  fi
}

if ! git merge-base HEAD upstream-main >/dev/null 2>&1; then
  root=$(git rev-list --max-parents=0 HEAD | tail -n 1)
  root_tree=$(git rev-parse "$root^{tree}")
  start=$(git log --format='%H %T' upstream-main | awk -v t="$root_tree" '$2 == t { print $1; exit }')
  if [ -z "$start" ]; then
    issue "Updates from Open Family Directory can't find where this copy started" \
      "This copy's first commit matches no version of Open Family Directory, so updates can't be merged automatically. From a clone of this repository, run: git pull --allow-unrelated-histories $UPSTREAM main, resolve any conflicts, then git push."
    echo "No upstream commit matches this copy's first commit; opened an issue."
    exit 0
  fi
  tie=$(git commit-tree "HEAD^{tree}" -p HEAD -p "$start" -m "Record where this copy started in Open Family Directory")
  git reset -q --hard "$tie"
  git push origin "HEAD:$BASE"
  echo "Linked this copy to upstream commit $start."
fi

if git merge-base --is-ancestor upstream-main HEAD; then
  echo "Already up to date."
  exit 0
fi

# The job's token may not change workflow files, so an update that does is left for a person.
if [ -n "$(git diff --name-only HEAD...upstream-main -- .github/workflows)" ]; then
  issue "Updates from Open Family Directory need one manual step" \
    "This week's update changes the repository's own automation (.github/workflows), which GitHub does not let the update job push. From a clone of this repository, run: git pull $UPSTREAM main, then git push. Close this issue afterwards."
  echo "The update touches workflow files; opened an issue for the manual step."
  exit 0
fi

if [ "$AUTO_MERGE" = "true" ] && git merge --no-edit upstream-main; then
  git push origin "HEAD:$BASE"
  echo "Merged and pushed; Vercel deploys it."
  exit 0
fi
git merge --abort 2>/dev/null || true

git push --force origin upstream-main:upstream-updates
open=$(gh pr list --head upstream-updates --state open --json number --jq '.[0].number // empty')
if [ -z "$open" ]; then
  gh pr create --base "$BASE" --head upstream-updates \
    --title "Updates from Open Family Directory" \
    --body "This week's changes from Open Family Directory. Merge to take them; Vercel deploys the merge. If GitHub reports a conflict, it is with a change made in this copy, most often in family.config.ts."
else
  echo "Pull request #$open is open; its branch now has the latest changes."
fi
