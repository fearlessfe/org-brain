import { useState } from 'react'
import { Text, View, Linking } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import { randomUUID } from 'expo-crypto'
import { fetch as expoFetch } from 'expo/fetch'
import { File } from 'expo-file-system'
import { getDocumentAsync } from 'expo-document-picker'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import {
  DELIVERABLE_MEDIA_TYPE_BY_EXTENSION,
  DELIVERABLE_MAX_FILE_BYTES,
  type DeliverableSubmission,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { TaskGroup, type TaskContext, type Run } from './TaskControls'
import type { ChangeWork } from './TaskActivity'
import { valueOf } from './workspace-service'
import { useWorkspaceAction } from './workspace-queries'

export function RevisionPreview({
  bridge,
  revisionId
}: {
  bridge: ProjectAssistantBridge
  revisionId: string
}) {
  const [open, setOpen] = useState(false)
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const result = useQuery({
    queryKey: ['preview', revisionId],
    enabled: open,
    queryFn: () => valueOf(bridge.getProjectDeliverablePreview({ revisionId })),
    staleTime: 0
  })
  const preview = result.data?.preview
  return (
    <View style={styles.group}>
      <Action
        label={
          (open ? t('task.close', 'Close') : t('task.preview', 'Preview')) +
          ' · ' +
          (result.data?.fileName ?? revisionId.slice(0, 8))
        }
        onPress={() => setOpen(!open)}
      />
      {open && (
        <>
          <QueryFeedback query={result} />
          {!!preview &&
            !result.error &&
            (preview.kind === 'text' ? (
              <Text selectable style={styles.body}>
                {preview.text}
              </Text>
            ) : (
              <Action
                label={t('task.openFile', 'Open file')}
                disabled={result.isFetching}
                onPress={async () => {
                  const latest = await result.refetch()
                  const file = latest.data?.preview
                  if (
                    latest.isSuccess &&
                    file &&
                    file.kind !== 'text' &&
                    file.url.startsWith('https://')
                  ) {
                    await Linking.openURL(file.url)
                  }
                }}
              />
            ))}
        </>
      )}
    </View>
  )
}

async function selectDocument(error: string) {
  const pick = await getDocumentAsync({ multiple: false, copyToCacheDirectory: true })
  if (pick.canceled) {
    return
  }
  const asset = pick.assets[0]
  const body = new File(asset.uri)
  const mediaType = Object.entries(DELIVERABLE_MEDIA_TYPE_BY_EXTENSION).find(([ext]) =>
    asset.name.toLowerCase().endsWith('.' + ext)
  )?.[1]
  if (!mediaType || body.size <= 0 || body.size > DELIVERABLE_MAX_FILE_BYTES) {
    throw new Error(error)
  }
  const hash = sha256.create()
  const reader = body.stream().getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        break
      }
      hash.update(value)
    }
  } finally {
    reader.releaseLock()
  }
  return {
    body,
    file: {
      fileName: asset.name,
      mediaType,
      byteSize: body.size,
      sha256: bytesToHex(hash.digest())
    }
  }
}

function markdownFile(text: string) {
  const body = new Uint8Array(utf8ToBytes(text))
  return {
    body,
    file: {
      fileName: 'delivery.md',
      mediaType: 'text/markdown',
      byteSize: body.length,
      sha256: bytesToHex(sha256(body))
    }
  }
}

export function TaskFiles({
  task,
  canSubmit,
  canUpload,
  run,
  change
}: {
  task: TaskContext
  canSubmit: boolean
  canUpload: boolean
  run?: Run
  change: ChangeWork
}) {
  const { project, plan, bridge, action } = task
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const scope = { projectId: project.id, planId: plan.id }
  const files = useQuery({
    queryKey: ['files', plan.id],
    queryFn: () => valueOf(bridge.listProjectDeliverables(scope)),
    refetchInterval: 15000
  })
  const upload = useWorkspaceAction()
  const [selected, select] = useState<DeliverableSubmission[]>([])
  const [artifact, setArtifact] = useState('')
  const [revisionText, setRevisionText] = useState<string>()
  const [evidence, setEvidence] = useState('')
  const disabled = action.busy || upload.busy
  const choose = (deliverableId: string, revisionId: string) => {
    select((current) => [
      ...current.filter((f) => f.deliverableId !== deliverableId),
      ...(current.some((f) => f.revisionId === revisionId)
        ? []
        : [{ deliverableId, revisionId, role: 'primary' as const }])
    ])
  }
  const save = (deliverableId?: string, markdown?: string) =>
    upload.run({ deliverableId, markdown, scope }, async (requestId) => {
      const picked = markdown
        ? markdownFile(markdown)
        : await selectDocument(t('task.unsupported', 'Unsupported file type or size.'))
      if (!picked) {
        return
      }
      const { body, file } = picked
      const input = { ...file, requestId: markdown ? requestId : randomUUID() }
      const { revision, upload: target } = await valueOf(
        deliverableId
          ? bridge.createProjectDeliverableRevision({ deliverableId, ...input })
          : bridge.createProjectDeliverable({
              ...scope,
              ...input,
              title: file.fileName.slice(0, 200)
            })
      )
      if (!target.url.startsWith('https://') && new URL(target.url).origin !== task.apiOrigin) {
        throw new Error(t('task.uploadError', 'File upload failed.'))
      }
      const response = await expoFetch(target.url, {
        method: 'PUT',
        headers: target.headers,
        body,
        credentials: 'omit',
        redirect: 'error'
      })
      if (!response.ok) {
        throw new Error(t('task.uploadError', 'File upload failed.'))
      }
      await valueOf(
        bridge.completeProjectDeliverableUpload({
          revisionId: revision.id,
          requestId: randomUUID()
        })
      )
      if (canSubmit) {
        choose(revision.deliverableId, revision.id)
      }
      setRevisionText(undefined)
    })
  const result = run?.phase === 'submitted' && run.parallel ? run.artifact : undefined
  return (
    <>
      <TaskGroup
        initial={canSubmit}
        label={t('task.files', 'Versioned files') + ' · ' + (files.data?.items.length ?? 0)}
      >
        <QueryFeedback query={files} />
        {canUpload && (
          <Action
            disabled={disabled}
            label={t('task.upload', 'Upload file')}
            onPress={() => void save()}
          />
        )}
        {canUpload && !!result && (
          <Action
            disabled={disabled}
            label={t('task.saveCopy', 'Save delivery.md to team files')}
            onPress={() => void save(undefined, result)}
          />
        )}
        {canSubmit && !!result && (
          <TaskGroup label={t('task.edit', 'Revise the previous document')}>
            <TextField
              multiline
              maxLength={4000}
              value={revisionText ?? result}
              onChangeText={setRevisionText}
              style={styles.editor}
            />
            <Text style={styles.meta}>
              {t('task.revisionHint', 'Save a version, then submit it with your notes.')}
            </Text>
            {files.data?.items
              .filter((item) => item.title === 'delivery.md')
              .map((item) => (
                <Action
                  key={item.id}
                  label={
                    t('task.revised', 'Save revision') +
                    ' · ' +
                    item.title +
                    ' · ' +
                    item.id.slice(0, 8)
                  }
                  disabled={disabled || !revisionText?.trim() || revisionText === result}
                  onPress={() => void save(item.id, revisionText)}
                />
              ))}
            <Action
              label={t('task.saveNew', 'Save as separate document')}
              disabled={disabled || !revisionText?.trim() || revisionText === result}
              onPress={() => void save(undefined, revisionText)}
            />
          </TaskGroup>
        )}
        {upload.busy && <Text style={styles.meta}>{t('task.uploading', 'Uploading…')}</Text>}
        {upload.error && <Text style={styles.error}>{upload.error.message}</Text>}
        {files.data?.items.map((item) => (
          <View key={item.id} style={styles.panel}>
            <Text style={styles.title}>{item.title}</Text>
            {item.revisions
              .filter((r) => r.status === 'ready')
              .map((r) => (
                <View key={r.id} style={styles.group}>
                  <Text style={styles.meta}>
                    v{r.revision} · {r.fileName} · {r.byteSize} B
                  </Text>
                  {canSubmit && (
                    <Action
                      label={t('task.attach', 'Attach version') + ' ' + r.revision}
                      disabled={disabled}
                      selected={selected.some((f) => f.revisionId === r.id)}
                      onPress={() => choose(item.id, r.id)}
                    />
                  )}
                  <RevisionPreview bridge={bridge} revisionId={r.id} />
                </View>
              ))}
            {canUpload && (
              <Action
                label={t('task.newVersion', 'Upload new version')}
                disabled={disabled}
                onPress={() => void save(item.id)}
              />
            )}
            {canUpload && !!result && item.title === 'delivery.md' && (
              <Action
                label={t('task.saveVersion', 'Save delivery.md as new version')}
                disabled={disabled}
                onPress={() => void save(item.id, result)}
              />
            )}
          </View>
        ))}
      </TaskGroup>
      {canSubmit && (
        <TaskGroup label={t('task.manual', 'Submit manually')}>
          <TextField
            multiline
            maxLength={4000}
            label={t('task.artifact', 'Delivery')}
            value={artifact}
            onChangeText={setArtifact}
          />
          <TextField
            multiline
            maxLength={4000}
            label={t('task.evidence', 'Evidence and findings')}
            value={evidence}
            onChangeText={setEvidence}
          />
          <Action
            primary
            disabled={disabled || !artifact.trim() || !evidence.trim()}
            label={
              t('task.submit', 'Submit delivery') +
              ' · ' +
              selected.length +
              ' ' +
              t('task.attached', 'attached files')
            }
            onPress={() =>
              void change({
                kind: 'submit',
                artifact,
                evidence,
                ...(selected.length && { deliverables: selected })
              })
            }
          />
        </TaskGroup>
      )}
    </>
  )
}
