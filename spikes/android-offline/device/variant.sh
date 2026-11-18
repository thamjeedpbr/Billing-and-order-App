# usage: variant.sh "<node flags>"  — restart PGlite with the flags, 60 bills, report peak memory
export NODE_FLAGS="$1"
sh /data/local/tmp/bo/db-start.sh bench | head -1
sh /data/local/tmp/bo/bench.sh 60 | grep -E 'medianMs|p95Ms|maxMs|after:'
