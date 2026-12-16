#!/bin/bash
# TaskFlow Pro - Hourly Backup Script
# Installed on each server as /opt/backup.sh, run by cron: 0 * * * * /opt/backup.sh
#
# 2026-12-16: the database runs in WAL mode, so copying only taskflow.db missed every
# write still sitting in taskflow.db-wal (backups looked OK but were 8 days old).
# The snapshot is now taken with SQLite's online backup API and verified before it counts.
# Rotation sorts by the timestamp in the file name, never by mtime.

set -eu

BACKUP_ROOT="${BACKUP_ROOT:-/opt/backups}"
HOURLY_DIR="$BACKUP_ROOT/hourly"
DAILY_DIR="$BACKUP_ROOT/daily"
CONTAINER_NAME="taskflow"
DATA_DIR="/app/backend/data"
LOG_FILE="$BACKUP_ROOT/backup.log"

mkdir -p "$HOURLY_DIR" "$DAILY_DIR"

TIMESTAMP=$(date +%Y%m%d_%H%M%S)
DATE=$(date +%Y%m%d)

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" >> "$LOG_FILE"
}

# prune_by_name DIR GLOB KEEP: delete all but the newest KEEP files (timestamp is in the name)
prune_by_name() {
    find "$1" -maxdepth 1 -type f -name "$2" | sort -r | tail -n +"$(($3 + 1))" | xargs -r rm -f
}

# Check if container is running
if ! docker ps --filter "name=$CONTAINER_NAME" --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"; then
    log "ERROR: Container $CONTAINER_NAME not running, skipping backup"
    exit 1
fi

HOURLY_DB="$HOURLY_DIR/taskflow-$TIMESTAMP.db"
HOURLY_KEY="$HOURLY_DIR/taskflow-$TIMESTAMP.key"
INNER_DB="$DATA_DIR/backups/taskflow-$TIMESTAMP.db"

# 1. Consistent snapshot inside the container (also what the BackupMonitor UI lists).
#    Written as .tmp, verified, then renamed, so a half-written file never looks like a backup.
if ! RESULT=$(docker exec -i "$CONTAINER_NAME" node - "$DATA_DIR" "$INNER_DB" 2>&1 <<'NODE'
const fs = require('fs');
const path = require('path');
const Database = require('/app/backend/node_modules/better-sqlite3');
const [dataDir, dest] = process.argv.slice(2);
const tmp = dest + '.tmp';
const clean = () => ['', '-wal', '-shm', '-journal'].forEach((s) => fs.rmSync(tmp + s, { force: true }));
const counts = (db) => ['users', 'attendance_records'].map((t) => db.prepare(`SELECT count(*) n FROM ${t}`).get().n);
(async () => {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  clean();
  const src = new Database(path.join(dataDir, 'taskflow.db'), { readonly: true, fileMustExist: true, timeout: 15000 });
  const live = counts(src);
  await src.backup(tmp);
  src.close();
  const copy = new Database(tmp, { fileMustExist: true });
  copy.pragma('journal_mode = DELETE'); // single self-contained file, no side files needed
  const check = copy.pragma('integrity_check', { simple: true });
  const saved = counts(copy);
  copy.close();
  if (check !== 'ok') throw new Error('integrity_check: ' + check);
  if (saved.some((n, i) => n < live[i])) throw new Error(`row counts short: live ${live} backup ${saved}`);
  fs.renameSync(tmp, dest);
  console.log(`users=${saved[0]} attendance=${saved[1]}`);
})().catch((e) => { clean(); console.error(e.message); process.exit(1); });
NODE
); then
    log "ERROR: Hourly backup failed: $(echo "$RESULT" | tail -1)"
    exit 1
fi

# 2. Copy the verified snapshot and the key out to the host
if docker cp "$CONTAINER_NAME:$INNER_DB" "$HOURLY_DB.tmp" >/dev/null 2>&1 \
    && docker cp "$CONTAINER_NAME:$DATA_DIR/.db-key" "$HOURLY_KEY" >/dev/null 2>&1 \
    && [ -s "$HOURLY_DB.tmp" ] && [ -s "$HOURLY_KEY" ]; then
    mv "$HOURLY_DB.tmp" "$HOURLY_DB"
    log "Hourly backup OK: taskflow-$TIMESTAMP.db ($(du -h "$HOURLY_DB" | cut -f1), $RESULT)"
else
    rm -f "$HOURLY_DB.tmp" "$HOURLY_KEY"
    log "ERROR: Hourly backup failed: could not copy snapshot or key to host"
    exit 1
fi

# 3. Daily backup: keep one backup per day (first run of the day)
DAILY_DB="$DAILY_DIR/taskflow-$DATE.db"
DAILY_KEY="$DAILY_DIR/taskflow-$DATE.key"
if [ ! -f "$DAILY_DB" ]; then
    cp "$HOURLY_KEY" "$DAILY_KEY"
    cp "$HOURLY_DB" "$DAILY_DB"
    log "Daily backup OK: taskflow-$DATE.db"
fi

# 4. Cleanup: 48 hourly, 7 daily, 48 inside the container
prune_by_name "$HOURLY_DIR" 'taskflow-*.db' 48
prune_by_name "$HOURLY_DIR" 'taskflow-*.key' 48
prune_by_name "$DAILY_DIR" 'taskflow-*.db' 7
prune_by_name "$DAILY_DIR" 'taskflow-*.key' 7
docker exec "$CONTAINER_NAME" sh -c "cd $DATA_DIR/backups && ls -1 taskflow-*.db | sort -r | tail -n +49 | xargs -r rm -f" 2>/dev/null || true

HOURLY_COUNT=$(find "$HOURLY_DIR" -maxdepth 1 -name 'taskflow-*.db' | wc -l)
DAILY_COUNT=$(find "$DAILY_DIR" -maxdepth 1 -name 'taskflow-*.db' | wc -l)
log "Status: $HOURLY_COUNT hourly, $DAILY_COUNT daily backups"

# 5. Uploads backup (added 2026-09-21): once per day, tar the uploads dir (keep 7).
UPLOADS_TGZ="$DAILY_DIR/uploads-$DATE.tar.gz"
if [ ! -f "$UPLOADS_TGZ" ]; then
    if ( set -o pipefail; docker cp "$CONTAINER_NAME:$DATA_DIR/uploads" - 2>/dev/null | gzip > "$UPLOADS_TGZ.tmp" ) && [ -s "$UPLOADS_TGZ.tmp" ]; then
        mv "$UPLOADS_TGZ.tmp" "$UPLOADS_TGZ"
        log "Uploads backup OK: uploads-$DATE.tar.gz ($(du -h "$UPLOADS_TGZ" | cut -f1))"
    else
        rm -f "$UPLOADS_TGZ.tmp"
        log "WARN: uploads backup failed"
    fi
fi
prune_by_name "$DAILY_DIR" 'uploads-*.tar.gz' 7
