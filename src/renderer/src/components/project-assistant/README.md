# Project assistant renderer

`ProjectAssistantView` is a standalone desktop entry. Mount it outside folder/worktree-dependent routes:

```tsx
import { ProjectAssistantView } from '@/components/project-assistant/ProjectAssistantView'

;<ProjectAssistantView />
```

It defaults to the existing `window.api.projectAssistant` bridge. Tests or an isolated host can pass a stable `bridge: ProjectAssistantBridge` prop. The renderer neither receives credentials nor selects service URLs, local paths or execution hosts. No new dependencies are required. The compatible optional `listMessages.direction: 'latest'` selects the newest window; old servers rejecting it fall back to the original pagination.

## Entry and global integration

The global sidebar mounts `ProjectAssistantSidebarEntry` even when no repository or folder exists. `AppWorkspaceShell` lazily mounts `ProjectAssistantPage`, which supplies the existing UI store's back action to `ProjectAssistantView`. Workspace selections and existing navigation history remain intact. The workspace right sidebar is hidden on this page.

`project-assistant` is a renderer-only top-level view. Both the live UI writer and the unload checkpoint omit it; the persisted UI type and RPC enum retain the previous view domain. Host layout broadcasts preserve the local active page. Closing the page returns to the previous view, and titlebar back/forward includes it. A restart returns to the last ordinary persisted page.

All copy uses the existing `translate('projectAssistant.…', English fallback)` mechanism. The 135 keys are registered in English and Chinese; other locales use the existing English fallback. There is no second localization runtime.

`ProjectAssistantView` creates one store for its stable bridge, subscribes to the session and disposes project/turn/session listeners when unmounted. React StrictMode cleanup/restart is covered. Account changes reset all selected objects, messages, context, proposals, plans, snapshots and UI drafts. There is no renderer persistence. Drafts survive a failed request, tab changes and a reconnect while the current project/conversation remains mounted; changing projects/conversations or closing the entry discards their unsent drafts.

## Data and interaction boundaries

- Projects and conversations are independent business objects; no Git, folder, PTY or agent-status APIs are used.
- Reads are fenced by account, project and conversation visit generations and per-resource request order. A response from a previous visit cannot repopulate the view after navigating back to the same ID. A successful context mutation invalidates an older pending context read.
- Generated output consumes cumulative SSE checkpoints. Duplicate/older events and other attempts cannot replace current text. Reconnect calls `getTurn`/`watchTurn`, never `submitTurn`; explicit retry and stop carry the current attempt ID. An unchanged failed send retains its idempotency key. Partial output is distinguished from completed messages, and context-save receipts are independent of model prose.
- Private notifications trigger authenticated bridge reads. They never supply content directly. A missing notification capability or unsupported backend operation is visible and does not produce a fake success. Reload/reconnect remains available.
- Context editing captures the base version when editing begins. A conflict retains the draft and original base. Reloading does not silently rebase; the user must review and explicitly choose the new base. History can be previewed and restored as a new version.
- Proposals show proposed operations and message sources before explicit accept/reject. Opening a plan by title follows its latest version through notifications; explicitly selecting a historical version pins it. Historical versions show an explicit link to the latest version before revision. Notifications refresh the opened version list. A submitted revision exits its one-shot mode without clearing text typed during the request; an externally superseded revision keeps its draft and requires an explicit new base. Accepting a plan suggestion remains a separate context patch with plan/version/section provenance.
- Conversations first request the latest 100 messages, restore the current turn immediately, and load earlier pages on demand. Refreshes merge by message identity and sequence without dropping loaded history. Notifications coalesce behind an in-flight history read. A long offline gap retains a cursor to recover the missing middle. Legacy servers show a notice until the user pages to the latest turn; no unbounded history scan is performed.
- Input snapshots are read through `getSnapshot`; the UI distinguishes missing/unverified memory, keyword matching and semantic recall using the snapshot's actual status.
- Source messages are located through existing authorized conversation/message pagination, with a total maximum of 100 read requests and early termination on navigation/dismissal. A source outside that bound is explicitly unavailable. A future direct-source endpoint can improve this without changing stored source types; no such endpoint was invented here.
- Content uses the existing sanitized `CommentMarkdown`. File/runtime links, file discovery, Mermaid execution and image expansion are not enabled. Only HTTP(S) links may navigate.

## Verification and remaining work

Tests cover store ownership, React DOM interactions through a typed bridge fixture, actual UI store navigation, and the real persistence writer against an in-process host authority. They do not emulate the server, prove model semantics, or replace actual Electron validation. See `cloud/docs/project-assistant-evidence/P11.md` for commands and results.

The required `$electron` skill was not present in the available skills or local skill/plugin cache search. No Electron app, visible window or computer-use session was launched. Hidden Playwright CDP, real backend/Auth/Realtime, actual account recovery callbacks and macOS/Linux/Windows user flows remain integration checks. P08 candidate production and real service/model integration remain separate acceptance dependencies.
