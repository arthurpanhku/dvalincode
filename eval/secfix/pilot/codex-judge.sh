#!/bin/sh
# Reads judge.mjs's prompt on stdin and prints the model's answer. The model has
# no web search, runs in an empty folder it cannot write to, and keeps no session.
# The diff goes to OpenAI, so use it only on code that is already public.
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
codex exec --ephemeral --ignore-user-config --ignore-rules --skip-git-repo-check \
  -s read-only -C "$dir" --color never -m "${SECFIX_MODEL:-gpt-5.6-luna}" \
  -c web_search='"disabled"' -c model_reasoning_effort="\"${SECFIX_EFFORT:-low}\"" \
  --disable shell_tool --disable unified_exec --disable apps --disable plugins -o "$dir/answer" - >"$dir/log" 2>&1 || { tail -5 "$dir/log" >&2; exit 1; }
cat "$dir/answer"
