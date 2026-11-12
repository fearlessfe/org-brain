"""Exercise the tunnel-only development stack without printing credentials."""
import base64
import html
import json
import os
from pathlib import Path
import re
import secrets
import socket
import struct
import time
import urllib.error
import urllib.parse
import urllib.request

root = Path(__file__).resolve().parent
env = dict(line.split('=', 1) for line in (root / '.env').read_text().splitlines() if '=' in line)
base = 'http://localhost:18900'
results = {}
def request(path, data=None, token=None, method=None):
    headers = {'apikey': env['ANON_KEY']}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if data is not None:
        headers['Content-Type'] = 'application/json'
    req = urllib.request.Request(base + path, data=json.dumps(data).encode() if data is not None else None, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as response:
        body = response.read()
        return json.loads(body) if body else None

assert request('/auth/v1/health')['name']
results['auth_health'] = True
email = 'infra-' + secrets.token_hex(6) + '@example.test'
password = secrets.token_urlsafe(24)
user_id = None
try:
    user = request('/auth/v1/signup', {'email': email, 'password': password})
    user_id = user['id']
    assert not user.get('email_confirmed_at')
    message = None
    for _ in range(15):
        with urllib.request.urlopen('http://localhost:18903/api/v1/messages', timeout=5) as response:
            messages = json.load(response)['messages']
        message = next((m for m in messages if any(t['Address'] == email for t in m['To'])), None)
        if message:
            break
        time.sleep(1)
    assert message, 'Verification email did not reach Mailpit'
    with urllib.request.urlopen('http://localhost:18903/api/v1/message/' + message['ID']) as response:
        mail = json.load(response)
    links = re.findall(r'https?://[^\s<>"\']+', html.unescape(mail['HTML']))
    confirmation = next(link for link in links if '/verify?' in link)
    parts = urllib.parse.urlsplit(confirmation)
    query = urllib.parse.parse_qs(parts.query)
    request('/auth/v1/verify', {'type': 'signup', 'token_hash': query['token'][0]})
    results['signup_email_confirmation'] = True
    session = request('/auth/v1/token?grant_type=password', {'email': email, 'password': password})
    assert session['user']['id'] == user_id
    results['password_login'] = True
    session = request('/auth/v1/token?grant_type=refresh_token', {'refresh_token': session['refresh_token']})
    results['session_refresh'] = True
    assert request('/auth/v1/user', token=session['access_token'])['id'] == user_id
    request('/rest/v1/', token=session['access_token'])
    results['rest_authenticated'] = True

    # Exercise the same WebSocket transport used by Supabase clients.
    sock = socket.create_connection(('127.0.0.1', 18900), timeout=10)
    key = base64.b64encode(os.urandom(16)).decode()
    path = '/realtime/v1/websocket?' + urllib.parse.urlencode({'apikey': env['ANON_KEY'], 'vsn': '1.0.0'})
    sock.sendall((f'GET {path} HTTP/1.1\r\nHost: localhost:18900\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
    head = b''
    while not head.endswith(b'\r\n\r\n'):
        head += sock.recv(1)
    assert b' 101 ' in head, 'WebSocket upgrade failed'
    payload = json.dumps({'topic': 'realtime:infra-smoke', 'event': 'phx_join', 'payload': {'config': {'broadcast': {'self': True}, 'presence': {'key': ''}, 'postgres_changes': [], 'private': False}, 'access_token': session['access_token']}, 'ref': '1'}).encode()
    mask = os.urandom(4)
    frame = bytes([0x81, 0x80 | 126]) + struct.pack('!H', len(payload)) + mask
    sock.sendall(frame + bytes(x ^ mask[i % 4] for i, x in enumerate(payload)))
    def exact(n):
        data = b''
        while len(data) < n:
            piece = sock.recv(n - len(data))
            if not piece:
                raise RuntimeError('WebSocket closed early')
            data += piece
        return data
    header = exact(2)
    length = header[1] & 127
    if length == 126:
        length = struct.unpack('!H', exact(2))[0]
    elif length == 127:
        length = struct.unpack('!Q', exact(8))[0]
    reply = json.loads(exact(length))
    assert reply['event'] == 'phx_reply' and reply['payload']['status'] == 'ok', 'Realtime join failed'
    sock.close()
    results['realtime_websocket_join'] = True
    request('/auth/v1/logout', token=session['access_token'], method='POST')
    try:
        request('/auth/v1/token?grant_type=refresh_token', {'refresh_token': session['refresh_token']})
        raise AssertionError('Logged-out refresh token was accepted')
    except urllib.error.HTTPError as error:
        assert error.code in (400, 401, 403)
    results['logout_revokes_refresh'] = True
finally:
    if user_id:
        request('/auth/v1/admin/users/' + user_id, token=env['SERVICE_ROLE_KEY'], method='DELETE')
(root / 'verification.json').write_text(json.dumps(results, indent=2) + '\n')
print(json.dumps(results, indent=2))
