# User requests

`ask_user` pauses a chat tool call for one to three questions. Questions support a single choice,
multiple choices, or a text answer. A user can add text to a choice or skip the question. Submitted
answers return to the same model run as an executed tool result. Questions and answers remain in
response parts when the completed conversation is loaded again.

Questions and credential requests share `request-store.ts`: one pending request per authenticated
issuer/user, current turn and attempt ownership, the worker generation and lease, cancellation,
five-minute expiry, and committed receipts. Credentials are the secure upload/use variants of
this lifecycle. Values still go through the credential cipher/executor and never become an
ordinary answer, response part, or model tool result.

The client probes `getUserRequestCapability` before opting a chat into `userInteractions: 1`.
`getUserRequest` reads the current question or credential form. `answerUserRequest` accepts answers
or cancellation for questions only. Credential submission/approval keeps its existing operations;
the strict v1 credential routes remain available for older clients. An older client never enables
the question tool, and a newer client falls back to the existing credential flow on older servers.
Question/answer fields in response parts additionally require `X-Orca-User-Requests: 1`; older
response-part clients receive the original tool activity shape without those new fields.

Migration 021 renames the existing request table to `user_requests` without copying credentials or
request data and adds the turn's question capability flag. Apply it before starting the new backend.
The generation heartbeat continues while waiting; a lost lease or stopped turn cannot accept a
late answer. Loss of contact disables the form and retains the local draft until status is checked.
