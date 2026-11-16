"""Create a server-local PostgreSQL backup, retaining the newest seven."""
from datetime import datetime, timezone
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent
os.umask(0o077)
folder = root / 'backups'
folder.mkdir(mode=0o700, exist_ok=True)
stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
partial = folder / (stamp + '.partial')
try:
    with partial.open('xb') as stream:
        subprocess.run(['docker', 'compose', '-f', 'compose.infrastructure.yaml', 'exec', '-T', 'db', 'pg_dump', '-U', 'supabase_admin', '-d', 'postgres', '-Fc'], cwd=root, stdout=stream, check=True)
    final = partial.with_suffix('.dump')
    partial.rename(final)
except BaseException:
    partial.unlink(missing_ok=True)
    raise
for old in sorted(folder.glob('*.dump'), reverse=True)[7:]:
    old.unlink()
print('PostgreSQL backup completed:', final.name)
