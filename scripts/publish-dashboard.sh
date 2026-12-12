#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  collect)
    # The collector also renders the dashboard and list pages, not the feed.
    git add -- docs/repos/index.html docs/repos/lists docs/data state feed
    message="chore: save public dashboard collection"
    ;;
  render)
    git add -- docs/repos/feed
    message="chore: refresh rendered feed pages"
    ;;
  *)
    echo "Usage: $0 collect|render" >&2
    exit 2
    ;;
esac

if git diff --cached --quiet; then
  echo "No changes for the $1 stage."
  exit 0
fi

git_as_bot=(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com')
"${git_as_bot[@]}" commit -m "$message"
for attempt in 1 2 3; do
  if git push; then exit 0; fi
  if [[ "$attempt" != 3 ]]; then "${git_as_bot[@]}" pull --rebase; fi
done
echo "::error::Could not push the $1 stage after three attempts."
exit 1
