import { app, powerMonitor } from 'electron'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { installRelayHost } from '../../runtime/mobile-cloud-relay/relay-host-install'
import { getWorkspaceRelayAccount } from '../project-assistant-desktop'
import { setWorkspaceRelaySignedIn, publishDesktopRelayStatus } from './main-process-relay-status'
import { mainProcessState as state } from '../main-process-state'

/**
 * The desktop's or Electron `orca serve`'s relay, as this process's own Orca account, so phones
 * reach it without a direct path. Register before proxy readiness; the install waits for it.
 */
export function startMainProcessRelayService(runtimeRpc: OrcaRuntimeRpcServer): void {
  const workspace = getWorkspaceRelayAccount()
  const host = installRelayHost({
    workspace,
    runtimeRpc,
    userDataPath: getProfileUserDataPath(),
    appVersion: app.getVersion(),
    whenNetworkReady: state.initialProxyApplicationReady,
    isFenced: () => state.isQuitting,
    onStatus: publishDesktopRelayStatus
  })
  state.core.relayHost = host
  if (workspace) {
    let subject: string | null | undefined
    const update = (next: string | null) => {
      if (next === subject) {
        return
      }
      if (subject || !next) {
        host.signOutStarted()
      }
      subject = next
      setWorkspaceRelaySignedIn(Boolean(subject))
      if (subject) {
        host.accountChanged()
      }
    }
    setWorkspaceRelaySignedIn(false)
    const unsubscribe = workspace.subscribe((session) =>
      update(session.kind === 'signed-in' ? session.subject : null)
    )
    void workspace
      .readContext()
      .then((context) => {
        if (subject === undefined) {
          update(context?.identity.userId ?? null)
        }
      })
      .catch(() => {})
    app.once('will-quit', unsubscribe)
  }
  powerMonitor.on('resume', () => state.core.relayHost?.ensureLive())
}
