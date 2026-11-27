#!/bin/bash
# 시험 과제 하나를 고치기 전 시점 복제본에서 처음부터 끝까지 돌린다.
#   run.sh <harness|solo> <과제 id>
# harness: 이 저장소의 하네스(Lead, opus)로. solo: 플러그인 없이 페이블 한 세션으로.
# 원본 저장소는 읽기만 한다(clone). 결과: $EVAL_OUT/<mode>/<id>/ 와 $EVAL_OUT/<mode>/out/<id>.json(.err, .time)
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${EVAL_OUT:-$HOME/orbit-eval/runs}
H=${HARNESS:-$HERE/../harness}
mode=$1; id=$2
t() { node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).find(x=>x.id===process.argv[2]);if(!t)process.exit(1);console.log(t[process.argv[3]])' "$HERE/tasks.json" "$id" "$1"; }
repo=$(t repo) || { echo "과제 없음: $id" >&2; exit 1; }
base=$(t base)
W="$OUT/$mode"; D="$W/$id"
mkdir -p "$W/out"; rm -rf "$D"
git clone -q "$repo" "$D" || exit 1
cd "$D" || exit 1
git checkout -q -B main "$base"
# 정답이 든 원격·다른 브랜치·태그를 지운다
git remote remove origin
git for-each-ref refs/heads --format="%(refname:short)" | grep -v "^main$" | xargs -n1 git branch -q -D 2>/dev/null
git tag -l | xargs -n1 git tag -d >/dev/null 2>&1
git reflog expire --expire=now --all; git gc -q --prune=now
git rev-parse HEAD > "$W/out/$id.base"
# 파이썬 환경: 원본 venv를 복제하고 편집 설치 경로만 이 복제본으로 바꾼다
if [ -d "$repo/.venv" ]; then
  cp -Rc "$repo/.venv" .venv 2>/dev/null || cp -R "$repo/.venv" .venv
  for p in .venv/lib/python*/site-packages/__editable__.*.pth; do [ -f "$p" ] && printf '%s\n' "$D/src" > "$p"; done
fi
req="$HERE/req/$id.txt"
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=3600000
start=$(date +%s)
if [ "$mode" = harness ]; then
  [ -f "$repo/.orbit/profile.json" ] && mkdir -p .orbit && cp "$repo/.orbit/profile.json" .orbit/
  { cat "$req"; printf '\n(사람에게 물을 수 없는 실행이다. 계획 확인이 필요한 트랙이면 받은 것으로 하고 끝까지 진행한다.)\n'; } |
  claude -p --plugin-dir "$H" --add-dir "$H" --agent orbit:lead --model opus --output-format json \
    --permission-mode acceptEdits \
    --allowedTools "Agent" "Read" "Grep" "Glob" "Write" "Edit" "Skill" "Workflow" "Bash" \
    > "$W/out/$id.json" 2> "$W/out/$id.err" &
else
  { cat "$req"; printf '\n(사람에게 물을 수 없는 실행이다. 고친 뒤 전체 테스트로 확인하고 main에 커밋까지 한다.)\n'; } |
  claude -p --model claude-fable-5-2 --output-format json \
    --permission-mode acceptEdits \
    --allowedTools "Agent" "Read" "Grep" "Glob" "Write" "Edit" "Bash" \
    > "$W/out/$id.json" 2> "$W/out/$id.err" &
fi
pid=$!
limit=$(t timeout); [ "$limit" = undefined ] && limit=3000
( sleep "$limit"; kill $pid 2>/dev/null ) & dog=$!
wait $pid; rc=$?
kill $dog 2>/dev/null
echo "exit=$rc seconds=$(( $(date +%s) - start ))" > "$W/out/$id.time"
