"""Install the isolated executor's IPv4 egress rules on its Linux Docker host."""
import argparse
import ipaddress
import json
import subprocess
import sys

NETWORK = 'orca-cloud-secret-egress'
SUBNET = '172.30.251.0/24'
CHAIN = 'ORCA-SECRET-EGRESS'
BLOCKED = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
           '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16',
           '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4']

parser = argparse.ArgumentParser()
parser.add_argument('--host-ip', required=True, type=ipaddress.IPv4Address)
args = parser.parse_args()
if sys.platform != 'linux':
    raise SystemExit('The isolated executor requires a Linux Docker host.')


def run(argv, check=True):
    return subprocess.run(argv, check=check, capture_output=True, text=True)


existing = run(['docker', 'network', 'inspect', NETWORK], check=False)
if existing.returncode:
    run(['docker', 'network', 'create', '--driver', 'bridge', '--subnet', SUBNET,
         '--ipv6=false', '--opt', 'com.docker.network.bridge.name=br-orcasecret',
         '--opt', 'com.docker.network.bridge.enable_icc=false', NETWORK])
else:
    network = json.loads(existing.stdout)[0]
    if (network.get('EnableIPv6') or network.get('Driver') != 'bridge'
            or network['IPAM']['Config'][0]['Subnet'] != SUBNET
            or network.get('Options', {}).get('com.docker.network.bridge.enable_icc') != 'false'):
        raise SystemExit('Existing sandbox network differs from the expected isolated subnet.')

run(['iptables', '-N', CHAIN], check=False)
for destination in [*BLOCKED, str(args.host_ip) + '/32']:
    tail = ['-d', destination, '-j', 'REJECT']
    if run(['iptables', '-C', CHAIN, *tail], check=False).returncode:
        run(['iptables', '-I', CHAIN, '1', *tail])
if run(['iptables', '-C', CHAIN, '-j', 'RETURN'], check=False).returncode:
    run(['iptables', '-A', CHAIN, '-j', 'RETURN'])
for parent, tail in [('DOCKER-USER', ['-s', SUBNET, '-j', CHAIN]),
                     ('INPUT', ['-s', SUBNET, '-j', 'REJECT'])]:
    if run(['iptables', '-C', parent, *tail], check=False).returncode:
        run(['iptables', '-I', parent, '1', *tail])
print('Isolated sandbox network prepared; private, host and metadata destinations denied.')
