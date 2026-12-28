# deploy

- In `db` one program per `docker exec`: an orphan there restarts PostgreSQL.
- Touch a backup destination only through `on_mount`: a silent mount hangs for ever.
- Never write into a file of a generation: others share it. Replace it by a rename.
- `backup.sh` reads `host.sh`: no function name twice. `deploy/tests/run.sh lint` holds these rules.
- Changed `backup_target.sh`? Raise its `VERSION`: a limited key runs the copy on the other machine.
