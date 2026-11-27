#!/bin/bash
# 채점기 점검: 정답 커밋을 결과로 넣으면 통과(ref), 고치기 전 그대로면 실패(null)여야 한다. 에이전트는 부르지 않는다.
#   selfcheck.sh [과제 id...]
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${EVAL_OUT:-$HOME/orbit-eval/runs}
ids=("$@")
[ ${#ids[@]} -eq 0 ] && ids=($(node -e 'for(const t of JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")))console.log(t.id)' "$HERE/tasks.json"))
for id in "${ids[@]}"; do
  read -r repo base tip < <(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).find(x=>x.id===process.argv[2]);console.log(t.repo,t.base,t.tip)' "$HERE/tasks.json" "$id")
  for mode in ref null; do
    D="$OUT/$mode/$id"; mkdir -p "$OUT/$mode/out"; rm -rf "$D"
    git clone -q "$repo" "$D"; [ $mode = ref ] && c=$tip || c=$base
    git -C "$D" checkout -q -B main "$c"
    cp -Rc "$repo/.venv" "$D/.venv"
    for p in "$D"/.venv/lib/python*/site-packages/__editable__.*.pth; do printf '%s\n' "$D/src" > "$p"; done
    echo "$base" > "$OUT/$mode/out/$id.base"; echo "exit=0 seconds=0" > "$OUT/$mode/out/$id.time"
    node "$HERE/score.mjs" $mode "$id" | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(r.mode,r.id,"pass="+r.pass,"hidden="+r.hidden.passed+"/"+(r.hidden.passed+r.hidden.failed),"full실패="+r.full.failed,r.hidden.names.slice(0,3).join(" "))'
    rm -rf "$D"
  done
done
