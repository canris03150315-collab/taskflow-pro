#!/bin/bash
# TaskFlow Pro - Container health check
# Runs via cron on each droplet: */30 * * * * /root/health-check.sh
# (Lived only on the servers until 2026-09-21; this is now the source of truth.)
LOG=/var/log/taskflow-health.log
DATE=$(date '+%Y-%m-%d %H:%M:%S')

if ! docker ps --format '{{.Names}}' | grep -q taskflow; then
  echo "[$DATE] CRITICAL: Container down — starting" >> $LOG
  docker start taskflow
  sleep 10
fi

# Check backend is responding (GET / returns 200 via Express)
ALIVE=$(docker exec taskflow wget -q -O /dev/null --spider http://127.0.0.1:3001/ 2>&1; echo $?)
if [ "$ALIVE" = "0" ]; then
  echo "[$DATE] OK" >> $LOG
else
  echo "[$DATE] WARN: Backend not responding — restarting" >> $LOG
  docker restart taskflow
  sleep 10
fi

tail -500 $LOG > $LOG.tmp && mv $LOG.tmp $LOG

# Disk guard (added 2026-09-21): the 2026-09-16 outage was a full disk, which the
# restart logic above can never fix. At >=80% run the safe cleanups and log it.
# Dangling-only image prune: `prune -a` would delete the taskflow-pro:rollback tag.
USAGE=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if [ "${USAGE:-0}" -ge 80 ]; then
  echo "[$DATE] WARN: disk ${USAGE}% - running safe cleanup" >> $LOG
  journalctl --vacuum-size=200M >/dev/null 2>&1
  docker image prune -f >/dev/null 2>&1
  USAGE=$(df --output=pcent / | tail -1 | tr -dc '0-9')
  if [ "${USAGE:-0}" -ge 90 ]; then
    echo "[$DATE] CRITICAL: disk still ${USAGE}% after cleanup - needs a human" >> $LOG
  else
    echo "[$DATE] disk after cleanup: ${USAGE}%" >> $LOG
  fi
fi
