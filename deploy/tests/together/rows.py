"""Every row of a hub's database, and what differs between two of them. For "run.sh together".

rows.py take <container of the database> <file>
rows.py compare <file before> <file after>      a line per difference; columns and tables that only one version has are left out
"""

import json
import pathlib
import subprocess
import sys


def take(container: str, to: str) -> None:
    def ask(statement: str) -> list[str]:
        psql = ["docker", "exec", container, "psql", "-qtAX", "-U", "yanshu", "-d", "yanshu", "-c", statement]
        return subprocess.run(psql, capture_output=True, text=True, check=True).stdout.splitlines()

    keys = dict(
        line.split("|")
        for line in ask(
            "SELECT i.indrelid::regclass, string_agg(a.attname, ',' ORDER BY a.attname) FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid AND c.relnamespace = 'public'::regnamespace "
            "JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indisprimary GROUP BY 1"
        )
    )
    # A line per row: JSON has no line break of its own. A bytea is in it, as hex.
    found = {table: {} for table in keys}
    for table, key in keys.items():
        for line in ask(f'SELECT to_jsonb(t) FROM "{table}" t'):
            row = json.loads(line)
            found[table]["|".join(str(row[name]) for name in key.split(","))] = row
    pathlib.Path(to).write_text(json.dumps(found))


def compare(before: str, after: str) -> None:
    old, new = (json.loads(pathlib.Path(file).read_text()) for file in (before, after))
    same = 0
    for table in sorted(old.keys() & new.keys()):
        gone, more = old[table].keys() - new[table].keys(), new[table].keys() - old[table].keys()
        changed: dict[str, int] = {}
        for key in old[table].keys() & new[table].keys():
            was, now = old[table][key], new[table][key]
            other = [name for name in was.keys() & now.keys() if was[name] != now[name]]
            same += not other
            for name in other:
                changed[name] = changed.get(name, 0) + 1
        for number, word in ((len(gone), "gone"), (len(more), "more")):
            if number:
                print(f"{table}: {number} {word}")
        if changed:
            print(f"{table}: " + ", ".join(f"{name} of {n}" for name, n in sorted(changed.items())))
    print(f"the same: {same} rows")


{"take": take, "compare": compare}[sys.argv[1]](*sys.argv[2:])
