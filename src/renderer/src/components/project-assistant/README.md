# Project assistant renderer

`ProjectAssistantView` is a standalone desktop entry. Mount it outside folder/worktree-dependent routes:

```tsx
import { ProjectAssistantView } from '@/components/project-assistant/ProjectAssistantView'

;<ProjectAssistantView />
```

It defaults to the existing `window.api.projectAssistant` bridge. Tests or an isolated host can pass a stable `bridge: ProjectAssistantBridge` prop. The renderer neither receives credentials nor selects service URLs, local paths or execution hosts. No new dependencies or public protocol changes are required.

## Entry and global integration

The integration owner still owns navigation, global locale catalogs and real service wiring. This task does not register a second route or alter existing workspace navigation. Add the entry at the app-level navigation boundary and keep it available without a selected repository or folder. Main/preload registration already exists on the baseline; the P05/P06/P09/P12 server registrations must be integrated before claiming working end-to-end flows.

All copy calls the existing `translate('projectAssistant.…', English fallback)` function. The fallback works without catalog mutation; add these keys through the repository localization pipeline when merging global catalogs. No renderer-side resource registration is performed.

`ProjectAssistantView` creates one store for its stable bridge, subscribes to the session and disposes project/turn/session listeners when unmounted. React StrictMode cleanup/restart is covered. Account changes reset all selected objects, messages, context, proposals, plans, snapshots and UI drafts. There is no renderer persistence. Drafts survive a failed request, tab changes and a reconnect while the current project/conversation remains mounted; changing projects/conversations or closing the entry discards their unsent drafts.

## Data and interaction boundaries

- Projects and conversations are independent business objects; no Git, folder, PTY or agent-status APIs are used.
- Reads are fenced by account, project and conversation visit generations and per-resource request order. A response from a previous visit cannot repopulate the view after navigating back to the same ID. A successful context mutation invalidates an older pending context read.
- Generated output consumes cumulative SSE checkpoints. Duplicate/older events and other attempts cannot replace current text. Reconnect calls `getTurn`/`watchTurn`, never `submitTurn`; explicit retry and stop carry the current attempt ID. An unchanged failed send retains its idempotency key. Partial output is distinguished from completed messages, and context-save receipts are independent of model prose.
- Private notifications trigger authenticated bridge reads. They never supply content directly. A missing notification capability or unsupported backend operation is visible and does not produce a fake success. Reload/reconnect remains available.
- Context editing captures the base version when editing begins. A conflict retains the draft and original base. Reloading does not silently rebase; the user must review and explicitly choose the new base. History can be previewed and restored as a new version.
- Proposals show proposed operations and message sources before explicit accept/reject. Plan revisions select a specific immutable version; accepting a plan suggestion is a separate context patch with plan/version/section provenance.
- Input snapshots are read through `getSnapshot`; the UI distinguishes missing/unverified memory, keyword matching and semantic recall using the snapshot's actual status.
- Source messages are located through existing authorized conversation/message pagination, with a total maximum of 100 read requests and early termination on navigation/dismissal. A source outside that bound is explicitly unavailable. A future direct-source endpoint can improve this without changing stored source types; no such endpoint was invented here.
- Content uses the existing sanitized `CommentMarkdown`. File/runtime links, file discovery, Mermaid execution and image expansion are not enabled. Only HTTP(S) links may navigate.

## Verification and remaining work

The two test files cover store ownership and real React DOM interactions through a typed bridge fixture. They do not emulate the server, prove model semantics, or replace actual Electron validation. See `cloud/docs/project-assistant-evidence/P11.md` for commands and results.

The required `$electron` skill was not present in the available skills or local skill/plugin cache search. No Electron app, visible window or computer-use session was launched. Hidden Playwright CDP, real backend/Auth/Realtime, actual account recovery callbacks and macOS/Linux/Windows user flows remain integration checks. P08 candidate production and P09 production plan generation are dependencies, even though the frozen bridge already exposes the corresponding actions.
