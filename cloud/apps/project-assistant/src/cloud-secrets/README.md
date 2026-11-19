# Cloud Agent credentials

Credentials use the shared [user-request lifecycle](../user-requests/README.md) as its secure
upload/use variants. Ordinary questions and credentials share request ownership and waiting;
credential values retain their separate encrypted delivery path.

Cloud Agent automatically opens an independent secure form when a user offers login details or
other secrets. Users provide a service and account, never an internal credential name. The server
generates an internal reference and records non-secret service/account/type metadata.
`orca_find_credentials` retrieves only that metadata for the current user, including from a new
conversation or workspace. The model selects a matching reference automatically and asks which
account to use only when needed. A repository URL matches its service hostname; accounts and
non-default ports remain distinct. The model can use the reference in an explicitly approved
sandbox command. The form displays the service/account in its purpose, not the internal name. A submitted value never becomes a chat message, snapshot, context entry,
memory record, model tool argument or model tool result. The model receipt contains only the
credential name and status. Program output is discarded.

To find repositories on `git.cowithai.com`, the model uses `orca_find_gitlab_projects` with a
token for that host. A personal access token with `read_api` scope can be supplied in the secure
form. Each approved query returns one page of visible project names, namespace paths and links.
An empty page is a successful query. Authentication, permission, rate limit and connection errors
have distinct results.

Credentials are personal to the authenticated issuer and subject, even inside a shared workspace.
The service stores AES-256-GCM ciphertext with the issuer, subject and name bound as authenticated
data. `PROJECT_ASSISTANT_SECRET_KEY` is a separate 64-character hexadecimal key in private operator
configuration. Preserve this key across deployments and protect it separately from database
backups; changing it prevents existing credentials from being decrypted. There is no plaintext
credential read operation and a legacy unnamed upload never overwrites an existing name. Submitting
an existing service/account/type identity replaces that credential and its internal reference.

Configure `PROJECT_ASSISTANT_SECRET_SERVER_NAME` to identify the execution host in the form. Using
a credential additionally requires the isolated executor described in
[`secret-executor/README.md`](../../../../infra/project-assistant/secret-executor/README.md),
with `PROJECT_ASSISTANT_SECRET_EXECUTOR_URL` (literal loopback HTTP) and a separate
`PROJECT_ASSISTANT_SECRET_EXECUTOR_KEY`. Never give the shared API a Docker socket or execute
arbitrary user programs under its service account.

The client probes `getSecretCapability` before sending `secretInteractions: 1` on a Cloud Agent
chat turn. Other chats, extraction and older clients keep their existing model requests and SSE
protocol. Pending forms use `getSecretRequest`; values use `submitSecret`; approval or decline uses
`resolveSecretRequest`. These operations recheck the requesting user, project access, current
attempt and lease. A team member cannot resolve another member's request. Secret submissions are
excluded from ordinary operation receipts and model snapshots.

Requests expire after five minutes. Approval is consumed once, and a lost executor response is
unverifiable rather than an invitation to repeat the command. Cancellation aborts the wait and
execution. A generation worker restart follows the existing interrupted-turn/retry behavior;
pending forms from an old lease cannot save a credential or authorize a command. The bounded,
per-subject generation worker continues serving other users while a form waits.

Run the focused model, credential-domain PostgreSQL, transport and renderer tests before deployment.
`verify-sandbox.mjs` exercises actual Linux Docker isolation and egress; hidden Electron checks
verify the form and approval UI. Mock transport tests alone do not establish real container or
model-provider compatibility.

Credential handling rules are included in the counted, fingerprinted system instructions only when
the reserved workspace agent has the negotiated tools. Older strict v1 clients receive the same
request shape; service/account context appears in the existing reason field. Existing unnamed
legacy credentials remain usable through their original internal references. Lookup never returns
ciphertext or secret values and requires a live authorized generation claim.

The isolated executor discards output and all files. Credential discovery does not establish
Git authentication support or provide persistent/local clone artifacts; the agent must report
these limits instead of claiming a repository was cloned.
