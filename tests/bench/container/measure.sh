#!/usr/bin/env bash
# BENCH_DIR=<dir> measure.sh <image> <engine> <parallel> : run the reader in a hardened container (2 CPU / 4 GB) and sample docker stats
img=$1; eng=$2; par=$3; name=mc007c-bench-$eng-$par
B=${BENCH_DIR:?set BENCH_DIR to a folder holding run.mjs and fx/}
docker rm -f $name >/dev/null 2>&1
MSYS_NO_PATHCONV=1 docker run -d --name $name --cpus 2 --memory 4g --pids-limit 64 --read-only --tmpfs /tmp:size=64m \
  --security-opt no-new-privileges:true --cap-drop ALL --network none -e OCR_ENGINE=$eng \
  -v "$B:/bench:ro" --entrypoint node $img /bench/run.mjs $eng $par >/dev/null
peakMem=0; peakCpu=0; n=0; sumCpu=0
while [ "$(docker inspect -f '{{.State.Running}}' $name 2>/dev/null)" = "true" ]; do
  line=$(docker stats --no-stream --format '{{.MemUsage}}|{{.CPUPerc}}|{{.PIDs}}' $name 2>/dev/null)
  mem=$(echo "$line" | cut -d'|' -f1 | awk '{print $1}'); cpu=$(echo "$line" | cut -d'|' -f2 | tr -d '%'); pids=$(echo "$line" | cut -d'|' -f3)
  mib=$(echo "$mem" | awk '/GiB/{sub("GiB","");printf "%d", $1*1024; next} /MiB/{sub("MiB","");printf "%d", $1; next} {print 0}')
  [ -n "$mib" ] && [ "$mib" -gt "$peakMem" ] && peakMem=$mib
  [ -n "$cpu" ] && { awk -v a="$cpu" -v b="$peakCpu" 'BEGIN{exit !(a>b)}' && peakCpu=$cpu; sumCpu=$(awk -v a="$sumCpu" -v b="$cpu" 'BEGIN{print a+b}'); n=$((n+1)); }
  [ -n "$pids" ] && [ "${pids:-0}" -gt "${peakPids:-0}" ] && peakPids=$pids
done
code=$(docker inspect -f '{{.State.ExitCode}} oom={{.State.OOMKilled}}' $name)
summary=$(docker logs $name 2>&1 | grep '"summary"' | tail -1)
err=$(docker logs $name 2>&1 | grep -iE "error|traceback|killed|resource" | head -3)
echo "{\"image\":\"$img\",\"exit\":\"$code\",\"peakMemMiB\":$peakMem,\"peakCpuPct\":$peakCpu,\"meanCpuPct\":$(awk -v a="$sumCpu" -v n="$n" 'BEGIN{printf "%.0f", (n? a/n : 0)}'),\"peakPids\":${peakPids:-0},\"run\":$summary}"
[ -n "$err" ] && echo "ERR: $err"
docker rm -f $name >/dev/null 2>&1
