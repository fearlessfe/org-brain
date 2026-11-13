"""Generate server-local credentials once; never print their values."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import sys
import time

root = Path(__file__).resolve().parent
target = root / '.env'
if target.exists():
    print('Existing .env retained; initialization skipped.')
    sys.exit(0)
os.umask(0o077)
secret = secrets.token_hex(32)
def jwt(role):
    def enc(value):
        return base64.urlsafe_b64encode(json.dumps(value, separators=(',', ':')).encode()).rstrip(b'=').decode()
    now = int(time.time())
    body = enc({'alg': 'HS256', 'typ': 'JWT'}) + '.' + enc({'role': role, 'iss': 'supabase', 'iat': now, 'exp': now + 365 * 86400})
    signature = base64.urlsafe_b64encode(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest()).rstrip(b'=').decode()
    return body + '.' + signature
values = {
    'POSTGRES_PASSWORD': secrets.token_hex(24), 'POSTGRES_HOST': 'db', 'POSTGRES_PORT': '5432', 'POSTGRES_DB': 'postgres',
    'JWT_SECRET': secret, 'JWT_EXPIRY': '3600', 'ANON_KEY': jwt('anon'), 'SERVICE_ROLE_KEY': jwt('service_role'),
    'SECRET_KEY_BASE': secrets.token_hex(64), 'REALTIME_DB_ENC_KEY': secrets.token_hex(8),
    'API_EXTERNAL_URL': 'http://localhost:18900/auth/v1', 'SITE_URL': 'http://localhost:18900',
    'ADDITIONAL_REDIRECT_URLS': 'http://localhost:18900,orca://project-assistant/auth-callback[?]state=*', 'DISABLE_SIGNUP': 'false',
    'ENABLE_EMAIL_SIGNUP': 'true', 'ENABLE_ANONYMOUS_USERS': 'false', 'ENABLE_EMAIL_AUTOCONFIRM': 'false',
    'SMTP_ADMIN_EMAIL': 'noreply@assistant.test', 'SMTP_HOST': 'mailpit', 'SMTP_PORT': '1025',
    'SMTP_USER': '', 'SMTP_PASS': '', 'SMTP_SENDER_NAME': 'Project Assistant Development',
    'MAILER_URLPATHS_INVITE': '/auth/v1/verify', 'MAILER_URLPATHS_CONFIRMATION': '/auth/v1/verify',
    'MAILER_URLPATHS_RECOVERY': '/auth/v1/verify', 'MAILER_URLPATHS_EMAIL_CHANGE': '/auth/v1/verify',
    'ENABLE_PHONE_SIGNUP': 'false', 'ENABLE_PHONE_AUTOCONFIRM': 'false', 'PGRST_DB_SCHEMAS': 'public',
}
with target.open('x') as f:
    f.write(''.join(f'{key}={value}\n' for key, value in values.items()))
print('Created .env with mode 0600; no credentials printed.')
