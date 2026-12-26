import { Folder, GitBranch } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { useWorkspaceRepositories, type RepositoryRequest } from './use-workspace-repositories'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { TextField } from '../components/composer-input/TextField'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useWorkspaceComputer } from './WorkspaceComputer'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'

export function WorkspaceGitRepositories({
  request,
  editable,
  children,
  readOnly
}: {
  editable: boolean
  request: RepositoryRequest
  children: ReactNode
  readOnly: boolean
}) {
  const { computer } = useWorkspaceComputer()
  return computer && !readOnly ? (
    <ComputerRepositories
      key={JSON.stringify([computer.id, request])}
      request={request}
      editable={editable}
      computer={computer}
    >
      {children}
    </ComputerRepositories>
  ) : (
    children
  )
}

function ComputerRepositories({
  request,
  editable,
  computer,
  children
}: {
  editable: boolean
  request: RepositoryRequest
  computer: { id: string; name: string }
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const { connected, catalog, data, open, page, url, setUrl, offset, error, busy, run, problems } =
    useWorkspaceRepositories(request, computer)
  if (!connected) {
    return children
  }
  if (!data || catalog.error) {
    return (
      <>
        <QueryFeedback query={catalog} />
        {children}
      </>
    )
  }
  const local = t('projectAssistant.repoLocal', 'Link local Git repository')
  const remote = t('projectAssistant.repoRemote', 'Clone and link')
  const remove = t('projectAssistant.repoRemove', 'Remove from project')
  const unlink = t('projectAssistant.repoUnlink', 'Unlink on this computer')
  const browse = t('projectAssistant.repoBrowse', 'Browse folders')
  const errorLabel = error && (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  )
  const chooseLocal = () => void run({ kind: 'local', offset: 0 })
  const choosePage = (next: number) =>
    page?.kind === 'choices' &&
    void run(
      page.path
        ? { kind: 'browse', path: page.path, offset: next }
        : { kind: 'local', offset: next }
    )
  return (
    <>
      <View style={styles.group}>
        <SectionHeader
          first
          title={t('projectAssistant.repositories', 'Repositories')}
          count={data.items.length}
        />
        <View style={styles.row}>
          <Action label={local} disabled={busy} onPress={chooseLocal} />
          {editable && (
            <Action label={remote} disabled={busy} onPress={() => open({ kind: 'remote' })} />
          )}
        </View>
        {!page && busy && <ActivityIndicator />}
        {!page && errorLabel}
        {data.items.map((row) => (
          <View style={styles.panel} key={row.repositoryId}>
            <View style={styles.row}>
              <GitBranch size={18} color={colors.textSecondary} />
              <Text style={styles.title}>{row.name}</Text>
            </View>
            {row.url && (
              <Text selectable style={styles.meta}>
                {row.url}
              </Text>
            )}
            {row.path && (
              <Text selectable style={styles.body}>
                {row.path}
              </Text>
            )}
            <Text style={styles.meta}>
              {[
                row.ready
                  ? t('projectAssistant.repoLinked', 'Linked')
                  : t('projectAssistant.repoUnlinked', 'Not linked on this computer'),
                row.branch
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <View style={styles.row}>
              {!row.ready && row.url && (
                <Action
                  label={t('projectAssistant.repoResolve', 'Find or clone')}
                  disabled={busy}
                  onPress={() => row.url && void run({ kind: 'resolve', url: row.url })}
                />
              )}
              {row.path && (
                <Action
                  label={unlink}
                  disabled={busy}
                  onPress={() => open({ kind: 'unlink', row, revision: data.revision })}
                />
              )}
              {editable && (
                <Action
                  label={remove}
                  disabled={busy}
                  onPress={() => open({ kind: 'remove', row, revision: data.revision })}
                />
              )}
            </View>
          </View>
        ))}
      </View>
      <BottomDrawer
        visible={!!page}
        dismissible={!busy}
        onClose={() => open()}
        scrollResetKey={JSON.stringify([page?.kind, page?.kind === 'choices' && page.path, offset])}
      >
        <SheetHeader
          title={
            page?.kind === 'remove'
              ? remove
              : page?.kind === 'unlink'
                ? unlink
                : page?.kind === 'remote' || (page?.kind === 'preview' && page.selection.clone)
                  ? remote
                  : local
          }
          subtitle={computer.name}
          leading={{ label: t('common.cancel', 'Cancel'), disabled: busy, onPress: () => open() }}
        />
        <View style={styles.group}>
          {errorLabel}
          {busy && (
            <View style={styles.row}>
              <ActivityIndicator />
              <Text style={styles.meta}>
                {page?.kind === 'preview' && page.selection.clone
                  ? t('projectAssistant.repoCloning', 'Cloning and linking…')
                  : t('projectAssistant.repoChecking', 'Checking repository…')}
              </Text>
            </View>
          )}
          {page?.kind === 'remote' && (
            <>
              <TextField
                accessibilityLabel={t('projectAssistant.repoAddress', 'Git repository URL')}
                placeholder={t('projectAssistant.repoAddress', 'Git repository URL')}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                maxLength={2048}
                value={url}
                onChangeText={setUrl}
                editable={!busy}
              />
              <Text style={styles.meta}>
                {t(
                  'projectAssistant.repoAuto',
                  'Orca checks registered repositories and the default clone location first. Confirm the destination before downloading.'
                )}
              </Text>
              <Action
                label={t('projectAssistant.repoResolve', 'Find or clone')}
                primary
                disabled={busy || !url.trim()}
                onPress={() => void run({ kind: 'resolve', url })}
              />
            </>
          )}
          {page?.kind === 'choices' && (
            <>
              {page.path ? (
                <Text selectable style={styles.meta}>
                  {page.path}
                </Text>
              ) : (
                <Action
                  label={browse}
                  disabled={busy}
                  onPress={() => void run({ kind: 'browse', offset: 0 })}
                />
              )}
              {page.path && page.git && (
                <Action
                  label={local}
                  primary
                  disabled={busy}
                  onPress={() => page.path && void run({ kind: 'inspect', path: page.path })}
                />
              )}
              {page.path && (
                <Action
                  label={
                    page.parent
                      ? t('projectAssistant.folderUp', 'Up one level')
                      : t('projectAssistant.repoKnown', 'Registered repositories')
                  }
                  disabled={busy}
                  onPress={() =>
                    page.parent
                      ? void run({ kind: 'browse', path: page.parent, offset: 0 })
                      : chooseLocal()
                  }
                />
              )}
              {!!page.directories.length && (
                <ListGroup>
                  {page.directories.map((entry) => (
                    <ListRow
                      key={entry.path}
                      leading={
                        page.path ? (
                          <Folder size={18} color={colors.textSecondary} />
                        ) : (
                          <GitBranch size={18} color={colors.textSecondary} />
                        )
                      }
                      title={entry.name}
                      subtitle={page.path ? undefined : entry.path}
                      wrapTitle
                      navigates
                      disabled={busy}
                      onPress={() =>
                        void run(
                          page.path
                            ? { kind: 'browse', path: entry.path, offset: 0 }
                            : { kind: 'inspect', path: entry.path }
                        )
                      }
                    />
                  ))}
                </ListGroup>
              )}
              {!page.git && page.path && <Text style={styles.meta}>{problems['not-git']}</Text>}
              <View style={styles.row}>
                {offset > 0 && (
                  <Action
                    label={t('projectAssistant.folderPrev', 'Previous page')}
                    disabled={busy}
                    onPress={() => choosePage(offset - 50)}
                  />
                )}
                {page.more && (
                  <Action
                    label={t('projectAssistant.folderMore', 'Next page')}
                    disabled={busy}
                    onPress={() => choosePage(offset + 50)}
                  />
                )}
              </View>
            </>
          )}
          {page?.kind === 'preview' && (
            <>
              <Text style={styles.meta}>
                {page.selection.clone
                  ? t('projectAssistant.repoDestination', 'Clone location')
                  : t('projectAssistant.repoReuse', 'Use existing checkout')}
              </Text>
              <Text selectable style={styles.body}>
                {page.selection.path}
              </Text>
              {page.selection.branch && <Text style={styles.meta}>{page.selection.branch}</Text>}
              <Text selectable style={styles.body}>
                {page.selection.url ??
                  t('projectAssistant.repoNoOrigin', 'Local Git repository without a remote')}
              </Text>
              <Text style={styles.meta}>
                {t(
                  'projectAssistant.repoNotice',
                  'The project shares the repository name and remote address, if available. The path stays on this computer and your paired device. Agents can use this repository for tasks.'
                )}
              </Text>
              <Action
                primary
                label={
                  page.selection.clone
                    ? remote
                    : t('projectAssistant.folderConfirm', 'Confirm link')
                }
                disabled={busy || data.revision !== page.revision}
                onPress={() =>
                  void run({ kind: 'link', selection: page.selection, revision: page.revision })
                }
              />
            </>
          )}
          {(page?.kind === 'remove' || page?.kind === 'unlink') && (
            <>
              <Text selectable style={styles.body}>
                {page.row.name}
              </Text>
              <Text style={styles.meta}>
                {page.kind === 'remove'
                  ? t(
                      'projectAssistant.repoRemoveWarning',
                      'Remove this repository for all project members? Local files and Git history are kept.'
                    )
                  : t(
                      'projectAssistant.repoUnlinkWarning',
                      'Only this computer is unlinked. Project members, local files and Git history are unaffected.'
                    )}
              </Text>
              <Action
                primary
                label={page.kind === 'remove' ? remove : unlink}
                disabled={busy || data.revision !== page.revision}
                onPress={() =>
                  void run({
                    kind: page.kind,
                    repositoryId: page.row.repositoryId,
                    revision: page.revision
                  })
                }
              />
            </>
          )}
        </View>
      </BottomDrawer>
    </>
  )
}
