import { useQueryClient } from '@tanstack/react-query'
import type {
  PersonalWorkItem,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import {
  workLabels,
  customSnooze,
  tomorrowMorning
} from '../../../src/shared/project-assistant-work'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction } from './workspace-queries'
import { valueOf } from './workspace-service'

export function WorkTiming({
  item,
  bridge,
  back
}: {
  item: PersonalWorkItem
  bridge: ProjectAssistantBridge
  back: () => void
}) {
  const t = useMobileTranslation()
  const styles = useWorkspaceStyles()
  const [expanded, setExpanded] = useState(false)
  const [custom, setCustom] = useState('')
  const until = customSnooze(custom)
  const action = useWorkspaceAction()
  const { itemKey, stateRevision, seenAt } = item
  const cache = useQueryClient()
  const marking = useRef<Promise<number | undefined> | null>(null)
  useEffect(() => {
    if (seenAt || stateRevision === undefined) {
      return
    }
    marking.current = bridge
      .updateMyWork({ itemKey, expectedRevision: stateRevision, action: { kind: 'seen' } })
      .then((result) => {
        void cache.invalidateQueries({ queryKey: ['work-target', itemKey] })
        return result.kind === 'ok' ? result.value.revision : undefined
      })
  }, [bridge, cache, itemKey, seenAt, stateRevision])
  const save = (time?: string) => {
    if (stateRevision === undefined) {
      return
    }
    void action.run({ itemKey, time }, async () => {
      const expectedRevision = seenAt ? stateRevision : ((await marking.current) ?? stateRevision)
      await valueOf(
        bridge.updateMyWork({
          itemKey,
          expectedRevision,
          action: time ? { kind: 'snooze', until: time } : { kind: 'restore' }
        })
      )
      back()
    })
  }
  const { details, risk } = workLabels(item, t)
  return (
    <View style={styles.panel}>
      <View style={styles.row}>
        <Text style={styles.meta}>{details}</Text>
        {!('expiresAt' in item) &&
          (item.group === 'later' ? (
            <Action
              label={t('projectAssistant.workRestore', 'Restore')}
              disabled={action.busy}
              onPress={() => save()}
            />
          ) : (
            <Action
              label={t('projectAssistant.workLater', 'Later')}
              selected={expanded}
              onPress={() => setExpanded(!expanded)}
            />
          ))}
      </View>
      {risk && <Text style={styles.body}>{risk}</Text>}
      {expanded && item.group !== 'later' && (
        <View style={styles.group}>
          <View style={styles.row}>
            <Action
              label={t('projectAssistant.workHour', 'In one hour')}
              disabled={action.busy}
              onPress={() => save(new Date(Date.now() + 3600000).toISOString())}
            />
            <Action
              label={t('projectAssistant.workMorning', 'Tomorrow at 9 AM')}
              disabled={action.busy}
              onPress={() => save(tomorrowMorning())}
            />
          </View>
          <TextField
            value={custom}
            label={t('projectAssistant.workCustom', 'Custom time · YYYY-MM-DD HH:mm')}
            onChangeText={setCustom}
          />
          <Action
            label={t('projectAssistant.workSnooze', 'Snooze')}
            disabled={!until || action.busy}
            onPress={() => until && save(until)}
          />
        </View>
      )}
      {action.error && <Text style={styles.error}>{action.error.message}</Text>}
    </View>
  )
}
