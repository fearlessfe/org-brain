# Isolated Cloud Agent credential execution

The Cloud Agent never runs an approved arbitrary program inside the shared API container. This Linux-only broker owns the Docker socket and starts a disposable sandbox for one approved operation. The API receives only a loopback URL and separate bearer key. Do not mount the Docker socket into the API or publish the broker port.

Build both images from this directory:

```sh
docker build -f Dockerfile.sandbox -t orca-secret-sandbox:local .
docker build -f Dockerfile.broker -t orca-secret-broker:local .
docker image inspect --format '{{.Id}}' orca-secret-sandbox:local
docker image inspect --format '{{.Id}}' orca-secret-broker:local
```

Use the returned immutable sandbox `sha256:…` image ID for `ORCA_SECRET_SANDBOX_IMAGE`. The broker rejects mutable tags supplied as its sandbox image. The base Node image follows the development service's pinned Node image; the Docker CLI comes from the pinned official Docker 28 image. Both Dockerfiles copy only the fixed runner/protocol files needed in their respective container.

Copy `compose.fragment.yaml` into the existing API Compose project, adjusting its image variables in the private server `.env`. Its broker uses `network_mode: service:api`, so it binds `127.0.0.1:4325` in the API's existing network namespace. Mount the broker's operation ledger as a persistent volume. This ledger contains only operation UUIDs and terminal statuses, never credential values. Keep it across replacement/restart; do not clear it to retry a command whose result is unknown.

Generate a separate random key of at least 32 characters and put it in `ORCA_SECRET_EXECUTOR_KEY`; pass the same key only to the API executor configuration. Do not use the credential-encryption key as the broker key. The broker's environment and Docker socket stay outside the sandbox. A sandbox gets the operation envelope through stdin, and its fixed runner passes the credential to the chosen child through stdin or its approved environment variable. Neither `docker create` arguments nor Docker `Config.Env` contain credential bytes. Docker logging is disabled for sandboxes, and child stdout/stderr are discarded.

The sandbox runs as UID/GID 65532 with a read-only root, a private 16 MiB `/work` tmpfs, no host mounts, no capabilities, no-new-privileges, 32 PIDs, 128 MiB memory and one CPU. Commands must use an absolute Linux executable path inside the image and `cwd: /work`. The pinned Node image provides `/usr/local/bin/node`; it does not inherit executables or files from the API server. The broker kills/removes the container on timeout or client cancellation. A lost execution response is `unverifiable`, never proof that an external side effect did not happen, and never grounds for automatic replay.

## GitLab project search

The approved project search uses a fixed sandbox entrypoint and sends the saved access token to
`https://git.cowithai.com/api/v4/projects` over HTTPS. It supports a search term and page number.
The broker returns up to 20 project names, namespace paths and links to the requesting conversation.
The ledger retains only the execution status. The ordinary command endpoint still discards output.
Build and deploy both images and the Cloud Agent API to enable project search.

## Network policy and restart ordering

The default sandbox network is `none`. For public network operations, run this on the Linux Docker host as root before starting the broker:

```sh
python3 secret-executor/prepare-network.py --host-ip 124.220.176.204
```

This creates `orca-cloud-secret-egress` on `172.30.251.0/24`, disables IPv6 and inter-container communication, and installs two protections: `DOCKER-USER` rejects private, loopback, link-local, metadata and host-public destinations; `INPUT` rejects sandbox-originating connections to the Docker host itself. It adds missing rules without flushing an active chain. The network is rejected if an existing network has incompatible addressing or isolation settings.

Set these only after the rules are verified:

```dotenv
ORCA_SECRET_SANDBOX_NETWORK=orca-cloud-secret-egress
ORCA_SECRET_NETWORK_POLICY=public-only
```

Docker and host restarts can recreate firewall state. The broker deliberately has `restart: "no"`; do not replace it with an automatic Docker restart policy. Install the supplied `orca-secret-executor.service.example` as a systemd service after checking its deployment paths and IP. It runs the network preparation before every broker start and orders restarts after Docker. Enable that service for boot. API calls fail closed while the broker is down.

The broker's persistent marker is written before container creation. Repeated operation IDs return the recorded receipt; a started marker left by a process crash returns `unverifiable` and is never executed again. Cancellation and shutdown stop attached commands where contact permits; inspect and remove any remaining `orca-secret-<operation UUID>` containers before restoring a failed broker. Retain the marker even after cleanup.

## Verification

Run local transport/protocol/replay checks without Docker:

```sh
ORCA_BACKGROUND_LAUNCH=1 node --test cloud/infra/project-assistant/secret-executor/execution-broker.test.mjs
ORCA_BACKGROUND_LAUNCH=1 pnpm --dir cloud/apps/project-assistant exec vitest run src/cloud-secrets/secret-executor.test.ts
```

Before enabling `orca_use_secret`, additionally run synthetic real-container invocations on the Linux deployment host. Prove stdin and environment delivery, UID 65532, inaccessible Docker socket/API files, output suppression, private-host/metadata network denial, public egress if enabled, timeout/cancellation cleanup, unchanged Docker `Config.Env`, and replay rejection. Passing the local fixture tests is not a claim that these Docker/kernel checks passed.

`verify-sandbox.mjs` runs those container checks using a freshly generated synthetic credential, without calling the Cloud Agent or creating business data:

```sh
ORCA_BACKGROUND_LAUNCH=1 \
ORCA_SECRET_SANDBOX_IMAGE=sha256:REPLACE_WITH_BUILT_IMAGE_ID \
ORCA_SECRET_SANDBOX_NETWORK=orca-cloud-secret-egress \
ORCA_SECRET_PUBLIC_TEST_HOST=124.220.176.204 \
node secret-executor/verify-sandbox.mjs
```
