"""Restore the latest backup into a temporary database, never over live data."""
from pathlib import Path
import secrets
import subprocess

root = Path(__file__).resolve().parent
prefix = ['docker', 'compose', '-f', 'compose.infrastructure.yaml', 'exec', '-T', 'db']
def run(args, **kw):
    return subprocess.run(prefix + args, cwd=root, check=True, **kw)
query = 'SELECT value FROM infrastructure.deployment_probe WHERE id = 1'
result = run(['psql', '-U', 'supabase_admin', '-d', 'postgres', '-Atc', query], capture_output=True, text=True)
assert result.stdout.strip() == 'orca-infrastructure-ready'
print('PostgreSQL restart persistence: PASS')
backup = max((root / 'backups').glob('*.dump'))
database = 'infra_restore_' + secrets.token_hex(6)
run(['createdb', '-U', 'supabase_admin', '-T', 'template0', database])
try:
    with backup.open('rb') as stream:
        run(['pg_restore', '-U', 'supabase_admin', '-d', database, '--exit-on-error'], stdin=stream)
    result = run(['psql', '-U', 'supabase_admin', '-d', database, '-Atc', query], capture_output=True, text=True)
    assert result.stdout.strip() == 'orca-infrastructure-ready'
    print('Full database backup restore into a temporary database: PASS')
finally:
    run(['dropdb', '-U', 'supabase_admin', database])
