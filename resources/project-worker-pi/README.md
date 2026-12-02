# Pi for Orca Workspace tasks

Copy this directory to a trusted location on the execution host, outside the task folder and the Orca profile. In the copy, run `npm ci --ignore-scripts`. Set these variables in the environment that starts `orca project worker`.

| Variable                                | Value                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `ORCA_PROJECT_PI_HOME`                  | Absolute path to the installed copy containing `index.mjs` and `node_modules`         |
| `ORCA_PROJECT_PI_MODEL`                 | Catalog model ID prefixed with `openai/` or `anthropic/`, for example `openai/gpt-4o` |
| `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | Execution host credential for the selected provider                                   |

The worker advertises Pi after the selected model, its credential configuration and the SDK's SQLite adapter load in the worker runtime. A successful probe does not contact the provider. Choose **Pi** when dispatching a Workspace task to that host.

Pi can read authorized task context and list, read or write visible text files under the task directory. File tools require an existing parent directory. Shell commands, links and hidden paths are outside the tool set. The model calls `submit_deliverable` with an artifact description, verification evidence and an optional HTTPS pull or merge request URL. Orca records the Git snapshot.

To continue a returned Pi delivery, select its original host and worktree. Keep the worktree and the private worker profile on that host. The supervisor verifies the previous submission and Git content before reopening its SQLite conversation. Fresh dispatches and commit restores start a separate conversation. Interrupting an active supervisor follows the worker's existing failure and reassignment procedure.
