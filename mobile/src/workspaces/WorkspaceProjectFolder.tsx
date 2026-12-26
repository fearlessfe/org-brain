import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Folder, FolderUp } from 'lucide-react-native'
import { useState } from 'react'
import { Text, View } from 'react-native'
import {
  PAIRING_WORKSPACE_PROJECT_FOLDER_METHOD,
  PairingWorkspaceProjectFolderResultSchema,
  type PairingWorkspaceProjectFolderParams,
  type ProjectFolderRequest
} from '../../../src/shared/remote-runtime/pairing/workspace-project-folder-contract'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { useWorkspaceComputer, WorkspaceComputerPicker } from './WorkspaceComputer'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'

const operation = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.workspace-project-folder',
    method: PAIRING_WORKSPACE_PROJECT_FOLDER_METHOD,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workspace-project-folder', PairingWorkspaceProjectFolderResultSchema)
  })
)

type Props = Omit<ProjectFolderRequest, 'change'> & { apiOrigin: string }
type Browse = NonNullable<PairingWorkspaceProjectFolderParams['browse']>

export function WorkspaceProjectFolder(props: Props) {
  const { computer } = useWorkspaceComputer()
  return (
    <>
      <WorkspaceComputerPicker />
      {computer && (
        <ComputerFolder
          key={JSON.stringify([
            computer.id,
            props.projectId,
            props.expectedSubject,
            props.apiOrigin
          ])}
          computer={computer}
          request={props}
        />
      )}
    </>
  )
}

function ComputerFolder({
  computer,
  request
}: {
  computer: { id: string; name: string }
  request: Props
}) {
  const { client, state } = useHostClient(computer.id)
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const cache = useQueryClient()
  const [browse, setBrowse] = useState<Browse>()
  const [change, setChange] = useState<ProjectFolderRequest['change']>()
  const connected = !!client && state === 'connected'
  const key = ['workspace-project-folder', computer.id, request]
  const problem = t(
    'projectAssistant.folderError',
    'Cannot access this folder. Check permissions or refresh and choose another folder.'
  )
  async function call(input: Pick<PairingWorkspaceProjectFolderParams, 'browse' | 'change'>) {
    if (!client || !connected) {
      throw new Error(
        t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
      )
    }
    const reply = await operation.request(
      client,
      { ...request, ...input },
      { failWhenDisconnected: true }
    )
    if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
      throw new Error(
        t(
          'projectAssistant.folderUpdate',
          'Update Orca on this computer to choose a project folder.'
        )
      )
    }
    const result = operation.interpret(reply)
    switch (result.status) {
      case 'ready':
      case 'listing':
        return result
      case 'desktop-signed-out':
      case 'subject-mismatch':
        throw new Error(
          t(
            'projectAssistant.folderAccount',
            'Sign in with the same project account on both devices.'
          )
        )
      case 'unavailable':
        throw new Error(
          t(
            'projectAssistant.folderHostUnavailable',
            'Connect to the paired desktop and enable its execution host.'
          )
        )
      case 'folder-error':
        throw new Error(problem)
    }
  }
  const current = useQuery({
    queryKey: key,
    enabled: connected,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const result = await call({})
      if (result.status !== 'ready') {
        throw new Error(problem)
      }
      return result.folder
    }
  })
  const listing = useQuery({
    queryKey: [...key, browse],
    enabled: connected && !!browse && !change,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const result = await call({ browse })
      if (result.status !== 'listing') {
        throw new Error(problem)
      }
      return result
    }
  })
  const save = useMutation({
    mutationFn: async (next: NonNullable<ProjectFolderRequest['change']>) => {
      const result = await call({ change: next })
      if (result.status !== 'ready') {
        throw new Error(problem)
      }
      return result.folder
    },
    retry: false,
    onSuccess: (folder) => {
      cache.setQueryData(key, folder)
      setChange(undefined)
      setBrowse(undefined)
    },
    onError: () => void current.refetch()
  })
  const folder = current.data
  const page = listing.data
  const title = t('projectAssistant.folderTitle', 'Project folder')
  const restore = t('projectAssistant.folderRestore', 'Restore default folder')
  const choose = t('projectAssistant.folderChoose', 'Choose a folder')
  function close() {
    if (save.isPending) {
      return
    }
    setChange(undefined)
    setBrowse(undefined)
    save.reset()
  }
  if (!connected) {
    return (
      <Text style={styles.meta}>
        {state === 'connecting' || state === 'handshaking'
          ? t('projectAssistant.folderConnecting', 'Connecting to computer…')
          : t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')}
      </Text>
    )
  }
  if (!folder || current.error) {
    return <QueryFeedback query={current} />
  }
  const linked = folder.path !== folder.defaultPath
  return (
    <>
      <View style={styles.panel}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.meta}>
          {t(
            'projectAssistant.folderUsage',
            'Choose the project folder for documents or a Git repository for code tasks.'
          )}
        </Text>
        <Text selectable style={styles.body}>
          {folder.path}
        </Text>
        {!folder.available && (
          <Text style={styles.error}>
            {t(
              'projectAssistant.folderMissing',
              'Folder missing or replaced. Choose it again or restore the default folder.'
            )}
          </Text>
        )}
        <View style={styles.row}>
          <Action label={choose} onPress={() => setBrowse({ offset: 0 })} />
          {linked && (
            <Action
              label={restore}
              onPress={() => setChange({ path: null, expectedPath: folder.path })}
            />
          )}
        </View>
      </View>
      <BottomDrawer
        visible={!!browse || !!change}
        dismissible={!save.isPending}
        onClose={close}
        scrollResetKey={JSON.stringify([browse, change])}
      >
        <SheetHeader
          title={change ? title : choose}
          subtitle={computer.name}
          leading={{
            label: t('common.cancel', 'Cancel'),
            onPress: close,
            disabled: save.isPending
          }}
        />
        <View style={styles.group}>
          {change ? (
            <>
              <Text style={styles.meta}>
                {t('projectAssistant.folderCurrent', 'Current folder')}
              </Text>
              <Text selectable style={styles.body}>
                {change.expectedPath}
              </Text>
              <Text style={styles.meta}>
                {t('projectAssistant.folderNext', 'Folder for new tasks')}
              </Text>
              <Text selectable style={styles.body}>
                {change.path ?? folder.defaultPath}
              </Text>
              <Text style={styles.meta}>
                {t(
                  'projectAssistant.folderNotice',
                  'Agents can modify files in the selected folder. Switching affects new tasks only. It does not move, merge or delete files. Running tasks keep their original folder.'
                )}
              </Text>
              {save.error && (
                <Text accessibilityRole="alert" style={styles.error}>
                  {save.error.message}
                </Text>
              )}
              <Action
                primary
                disabled={save.isPending || change.expectedPath !== folder.path}
                label={
                  change.path === null
                    ? restore
                    : t('projectAssistant.folderConfirm', 'Confirm link')
                }
                onPress={() => save.mutate(change)}
              />
            </>
          ) : (
            <>
              <QueryFeedback query={listing} />
              {page && !listing.error && (
                <>
                  <Text selectable style={styles.body}>
                    {page.path}
                  </Text>
                  {page.parent ? (
                    <Action
                      primary
                      label={t('projectAssistant.folderUse', 'Use this folder')}
                      disabled={page.path === folder.path && folder.available}
                      onPress={() => setChange({ expectedPath: folder.path, path: page.path })}
                    />
                  ) : (
                    <Text style={styles.meta}>
                      {t(
                        'projectAssistant.folderHome',
                        'Choose a subfolder of your home directory. For other locations, use the desktop app.'
                      )}
                    </Text>
                  )}
                  <ListGroup>
                    {page.parent && (
                      <ListRow
                        title={t('projectAssistant.folderUp', 'Up one level')}
                        leading={<FolderUp size={18} color={colors.textSecondary} />}
                        onPress={() => setBrowse({ path: page.parent ?? undefined, offset: 0 })}
                      />
                    )}
                    {page.directories.map((dir) => (
                      <ListRow
                        key={dir.path}
                        title={dir.name}
                        wrapTitle
                        navigates
                        leading={<Folder size={18} color={colors.textSecondary} />}
                        onPress={() => setBrowse({ path: dir.path, offset: 0 })}
                      />
                    ))}
                  </ListGroup>
                  {browse && (
                    <View style={styles.row}>
                      {browse.offset > 0 && (
                        <Action
                          label={t('projectAssistant.folderPrev', 'Previous page')}
                          onPress={() => setBrowse({ ...browse, offset: browse.offset - 50 })}
                        />
                      )}
                      {page.more && (
                        <Action
                          label={t('projectAssistant.folderMore', 'Next page')}
                          onPress={() => setBrowse({ ...browse, offset: browse.offset + 50 })}
                        />
                      )}
                    </View>
                  )}
                </>
              )}
            </>
          )}
        </View>
      </BottomDrawer>
    </>
  )
}
