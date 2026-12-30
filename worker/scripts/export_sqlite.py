#!/usr/bin/env python3
"""Export a Coverline v1 SQLite database to wire JSON without modifying it."""

import argparse
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path
from typing import Any

BOOL_FIELDS = frozenset({"mucus_atypical", "excluded", "excluded_from_stats", "prev_cycle_rise"})
JSON_FIELDS = frozenset({"mucus_features", "symptoms", "intercourse", "disturbances"})


def _from_db(name: str, value: Any) -> Any:
    if value is None:
        return None
    if name in BOOL_FIELDS:
        return bool(value)
    if name in JSON_FIELDS:
        return json.loads(value)
    return value


def _wire_row(row: sqlite3.Row, key_cols: tuple[str, ...]) -> dict[str, Any]:
    return {k: _from_db(k, row[k]) for k in row.keys() if k not in key_cols and k != "updated_at"}


def _export_conn(conn: sqlite3.Connection) -> dict[str, Any]:
    conn.row_factory = sqlite3.Row
    integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    if integrity != "ok":
        raise RuntimeError(f"integrity_check failed: {integrity}")
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version != 1:
        raise RuntimeError(f"unsupported schema version: {version}")

    data_version = conn.execute("SELECT value FROM meta WHERE key = 'data_version'").fetchone()[
        "value"
    ]

    def rows(table: str) -> list[sqlite3.Row]:
        return conn.execute(f"SELECT * FROM {table}").fetchall()

    return {
        "version": data_version,
        "sources": {str(r["id"]): _wire_row(r, ("id",)) for r in rows("sources")},
        "cycles": {r["id"]: _wire_row(r, ("id",)) for r in rows("cycles")},
        "days": {r["date"]: _wire_row(r, ("date",)) for r in rows("days")},
        "temps": {
            f"{r['date']}/{r['source_id']}": _wire_row(r, ("date", "source_id"))
            for r in rows("temps")
        },
        "settings": {r["key"]: json.loads(r["value"]) for r in rows("settings")},
        "history": [
            {
                "id": r["id"],
                "entity": r["entity"],
                "key": r["key"],
                "snapshot": json.loads(r["snapshot"]),
                "device": r["device"],
                "changed_at": r["changed_at"],
            }
            for r in conn.execute("SELECT * FROM history ORDER BY id").fetchall()
        ],
    }


def export_db(db_path: Path) -> dict[str, Any]:
    resolved = db_path.resolve()
    if not resolved.is_file():
        raise FileNotFoundError(f"database not found: {resolved}")

    wal = resolved.with_name(resolved.name + "-wal")
    if wal.exists() and wal.stat().st_size > 0:
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / resolved.name
            shutil.copy2(resolved, copy)
            shutil.copy2(wal, Path(tmp) / wal.name)
            shm = resolved.with_name(resolved.name + "-shm")
            if shm.exists():
                shutil.copy2(shm, Path(tmp) / shm.name)
            conn = sqlite3.connect(copy)
            try:
                return _export_conn(conn)
            finally:
                conn.close()

    conn = sqlite3.connect(f"file:{resolved}?mode=ro&immutable=1", uri=True)
    try:
        return _export_conn(conn)
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("db", type=Path, help="Path to coverline.db (never modified)")
    parser.add_argument("--out", type=Path, help="Write JSON to file instead of stdout")
    args = parser.parse_args()

    payload = export_db(args.db)
    text = json.dumps(payload, ensure_ascii=False)
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)

    print(
        f"exported cycles={len(payload['cycles'])} days={len(payload['days'])} "
        f"temps={len(payload['temps'])} history={len(payload['history'])}",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
