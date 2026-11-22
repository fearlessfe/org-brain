# Workspaces renderer

`ProjectAssistantView` is a standalone desktop entry. Mount it outside folder/worktree-dependent routes:

```tsx
import { ProjectAssistantView } from '@/components/project-assistant/ProjectAssistantView'

;<ProjectAssistantView />
```

It defaults to the existing `window.api.projectAssistant` bridge. Tests or an isolated host can pass a stable `bridge: ProjectAssistantBridge` prop. The renderer neither receives credentials nor selects service URLs, local paths or execution hosts. No new dependencies are required. The compatible optional `listMessages.direction: 'latest'` selects the newest window; old servers rejecting it fall back to the original pagination.

## Workspace creation and context identity

The user-facing container is a workspace. `AssistantWorkspaces` asks only for its name; context, conversations and plans are added inside that workspace. No folder, repository or local execution host is selected. English and Chinese navigation, creation, search and archive actions use workspace terminology.

`createWorkspace(name)` calls the existing `createProject` bridge operation without a description. The server defaults the legacy description to empty and initializes context v0 in the creation transaction. General is the default room. A separate **Cloud agent** entry opens the workspace's cloud context agent; each newly created ordinary room has its own cloud-agent identity. Completed user/agent turns from every room synchronize as unconfirmed raw material in the shared workspace memory, while formal context still requires an explicit save or accepted proposal. The workspace UUID remains the existing wire `projectId`: MemoryCore derives its team/agent scope from this UUID and the authenticated subject, so renaming keeps the same memory scope and equal display names remain isolated. Actual records synchronize after context or discussion is saved. The API, persisted IDs and memory prefixes are retained for compatibility with independently updated servers.

Migration 010 creates one `General` conversation in the workspace creation transaction and backfills existing workspaces without changing their conversations. A unique index prevents duplicate general rooms. Project membership creates participant records automatically, including when access is restored. Revocation blocks access through the existing project authorization check and preserves message authorship. Ordinary rooms retain their existing participant permissions.

Migration 011 adds one workspace-agent conversation to new and existing workspaces, preserving General and all existing messages. Its reserved `resourceId` identifies the role without adding wire fields, so older clients still see an ordinary conversation. The server returns this conversation first, even after backfilling a workspace with many rooms. The catalog opens it by default and the sidebar renders it above Rooms. Servers without migration 011 keep their existing room navigation. Both the agent and rooms use the existing cloud turn worker, context extraction and MemoryCore synchronization; there is no local agent process or scheduled task. The wire contract is unchanged; an older server can still return an empty conversation list.

## Entry and global integration

The global sidebar mounts `ProjectAssistantSidebarEntry` even when no repository or folder exists. While this page is active, it hides the local project/worktree header, creation controls, lists and workspace board, and detaches local project drops; returning to another page restores them. `AppWorkspaceShell` lazily mounts `ProjectAssistantPage`, which supplies the existing UI store's back action to `ProjectAssistantView`. Workspace selections and existing navigation history remain intact. The workspace right sidebar is hidden on this page.

`project-assistant` is a renderer-only top-level view. Both the live UI writer and the unload checkpoint omit it; the persisted UI type and RPC enum retain the previous view domain. Host layout broadcasts preserve the local active page. Closing the page returns to the previous view, and titlebar back/forward includes it. A restart returns to the last ordinary persisted page.

All copy uses the existing `translate('projectAssistant.…', English fallback)` mechanism. The keys are registered in English and Chinese; other locales use the existing English fallback. There is no second localization runtime.

`ProjectAssistantProvider` shares one store between the global sidebar and the page. It subscribes while the page is active and disposes project/turn/session listeners when leaving. The sidebar switches workspaces with a dropdown and lists only the selected workspace’s rooms, with General first. The standalone view supplies its own provider and navigation. React StrictMode cleanup/restart is covered. Account changes reset all selected objects, messages, context, proposals, plans, snapshots and UI drafts. There is no renderer persistence. Drafts survive a failed request, tab changes and a reconnect while the current workspace/conversation remains mounted; changing workspaces/conversations or closing the entry discards their unsent drafts.

## Data and interaction boundaries

- Workspaces and conversations are independent business objects; no Git, folder, PTY or agent-status APIs are used.
- A project notification denial triggers an authenticated context read. If that existing project operation returns not-found, the store closes project/turn subscriptions, clears loaded content and drafts, removes that project from the current list, and fences late reads. A missing notification route on an older backend or a temporary connection error is insufficient evidence to clear the project.
- Reads are fenced by account, project and conversation visit generations and per-resource request order. A response from a previous visit cannot repopulate the view after navigating back to the same ID. A successful context mutation invalidates an older pending context read.
- Generated output consumes cumulative SSE checkpoints. Duplicate/older events and other attempts cannot replace current text. Reconnect calls `getTurn`/`watchTurn`, never `submitTurn`; explicit retry and stop carry the current attempt ID. An unchanged failed send retains its idempotency key. Partial output is distinguished from completed messages, and context-save receipts are independent of model prose.
- Private notifications trigger authenticated bridge reads. They never supply content directly. A missing notification capability or unsupported backend operation is visible and does not produce a fake success. Reload/reconnect remains available.
- The context page reads authenticated memory-index status independently from save receipts. Pending indexing or cleanup is polled every two seconds; errors and disabled memory remain explicit with a manual status check. A status from another context version is not shown as current. Completing a turn, receiving a turn notification, refreshing the project, or opening the context tab refreshes status; an old synchronized result is hidden while that request runs.
- Context editing captures the base version when editing begins. A conflict retains the draft and original base. Reloading does not silently rebase; the user must review and explicitly choose the new base. History can be previewed and restored as a new version.
- Proposals show proposed operations and message sources before explicit accept/reject. A terminal turn event reloads proposals even when private notifications are unavailable or the answer failed after extraction. Opening a plan by title follows its latest version through notifications; explicitly selecting a historical version pins it. Historical versions show an explicit link to the latest version before revision. Notifications refresh the opened version list. A submitted revision exits its one-shot mode without clearing text typed during the request; an externally superseded revision keeps its draft and requires an explicit new base. Accepting a plan suggestion remains a separate context patch with plan/version/section provenance.
- Conversations open and refresh with the latest 20 messages. Scrolling up near the top loads up to 100 earlier messages and preserves the reading position. The latest page restores the current turn. Refreshes merge by message identity and sequence without dropping loaded history. Notifications coalesce behind an in-flight history read. A long offline gap retains a cursor to recover the missing middle. Legacy servers show a notice until the user pages to the latest turn.
- Input snapshots are read through `getSnapshot`; the UI distinguishes missing/unverified memory, keyword matching and semantic recall using the snapshot's actual status. Switching plan or version clears the previous document actions until the requested document arrives, so opening input cannot use a stale snapshot ID.
- Source messages are located through existing authorized conversation/message pagination, with a total maximum of 100 read requests and early termination on navigation/dismissal. A source outside that bound is explicitly unavailable. A future direct-source endpoint can improve this without changing stored source types; no such endpoint was invented here.
- Content uses the existing sanitized `CommentMarkdown`. File/runtime links, file discovery, Mermaid execution and image expansion are not enabled. Only HTTP(S) links may navigate.

## Verification and remaining work

Tests cover store ownership, React DOM interactions through a typed bridge fixture, actual UI store navigation, and the real persistence writer against an in-process host authority. They do not emulate the server, prove model semantics, or replace actual Electron validation. See `cloud/docs/project-assistant-evidence/P11.md` for commands and results.

Subsequent hidden Electron checks use the `$electron` skill and Playwright CDP against real Auth, PostgreSQL and model services. Core results are recorded in `cloud/docs/project-assistant-evidence/P14-client.md`; real private Realtime and two-client synchronization results are in `P14-client-realtime.md` beside it. Startup instructions are in `cloud/infra/project-assistant/client-validation.md`. The macOS E2E launcher uses an isolated mock keychain. Actual OS account callbacks, native credential prompts, full network recovery and Windows/Linux user flows remain separate integration checks.

The isolated development instance also passed the real hidden-Electron confirmed-context semantic flow: save → sourced recall → delete → empty recall → restore → new version/source binding. See `cloud/docs/project-assistant-evidence/P14-client-memory.md`; this does not establish unconfirmed-discussion recall or full A18/A19.

Completed unconfirmed discussion is also available through real semantic recall, with original author/message/offset provenance. The context page shows index synchronization independently from save receipts. Three initial cross-conversation/edit-boundary runs are recorded in `cloud/docs/project-assistant-evidence/P14-client-discussion.md`; derived layers and the complete failure matrix remain separate.
