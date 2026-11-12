"""Bind the existing MemoryCore without copying its model credentials."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import urllib.error
import urllib.request

root = Path(__file__).resolve().parent
os.umask(0o077)
target = root / 'memory.env'
if not target.exists():
    container = json.loads(subprocess.check_output(['docker', 'inspect', 'context-prod-tencent-memory']))[0]
    env = dict(item.split('=', 1) for item in container['Config']['Env'])
    key = env.get('TDAI_GATEWAY_API_KEY')
    if not key:
        raise SystemExit('Existing MemoryCore has no configured API key; refusing unauthenticated binding.')
    with target.open('x') as f:
        f.write('MEMORY_URL=http://127.0.0.1:18802\nMEMORY_API_KEY=' + key + '\nMEMORY_SERVICE_ID=orca-project-assistant\nMEMORY_TEAM_PREFIX=orca-project-assistant-\n')
env = dict(line.split('=', 1) for line in target.read_text().splitlines() if '=' in line)
headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env['MEMORY_API_KEY'], 'x-tdai-service-id': env['MEMORY_SERVICE_ID']}
probe = 'infra-' + secrets.token_hex(8)
scope = {'team_id': env['MEMORY_TEAM_PREFIX'] + probe, 'agent_id': probe, 'user_id': probe, 'session_id': probe}
def call(action, payload, current=scope):
    data = dict(current, **payload)
    req = urllib.request.Request(env['MEMORY_URL'] + '/v3/conversation/' + action, data=json.dumps(data).encode(), headers=headers)
    with urllib.request.urlopen(req, timeout=20) as response:
        result = json.load(response)
    assert result['code'] == 0, 'MemoryCore request failed: ' + action
    return result['data']
ids = []
try:
    added = call('add', {'messages': [{'role': 'user', 'content': 'Infrastructure verification marker; disposable test data.'}]})
    ids = added['accepted_ids']
    found = call('query', {'limit': 10})
    assert any(m['id'] in ids for m in found['messages'])
    other = dict(scope, team_id=scope['team_id'] + '-other')
    found_other = call('query', {'limit': 10}, current=other)
    assert not any(m['id'] in ids for m in found_other['messages'])
    print('MemoryCore authenticated write/read and alternate-team filter: PASS')
finally:
    if ids:
        deleted = call('delete', {'message_ids': ids})
        assert deleted['deleted_count'] == len(ids)
        assert not call('query', {'limit': 10})['messages']
        print('MemoryCore test message deletion: PASS')
print('Shared server credential saved only in mode-0600 memory.env. Scope filtering is not end-user authorization.')
