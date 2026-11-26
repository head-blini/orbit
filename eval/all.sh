#!/bin/bash
# 과제 여러 개를 한 번에 돌리고 채점한다. 동시에 JOBS개(기본 3).
#   all.sh <harness|solo> [과제 id...]   (id를 안 주면 tasks.json 전부)
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${EVAL_OUT:-$HOME/orbit-eval/runs}
mode=$1; shift
ids=("$@")
[ ${#ids[@]} -eq 0 ] && ids=($(node -e 'for(const t of JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")))console.log(t.id)' "$HERE/tasks.json"))
mkdir -p "$OUT/$mode"
printf '%s\n' "${ids[@]}" | xargs -P "${JOBS:-3}" -I{} bash -c '"$0/run.sh" "$1" "$2"; node "$0/score.mjs" "$1" "$2" > "$3/$1/$2.score.json" 2> "$3/$1/$2.score.err"' "$HERE" "$mode" {} "$OUT"
node "$HERE/report.mjs" "$mode"
