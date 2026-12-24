import { useEffect, useRef, useState } from 'react'
import * as Linking from 'expo-linking'
import { ActivityIndicator, Text, View } from 'react-native'
import { Mail, Plug } from 'lucide-react-native'
import {
  createPersonalConnectorsHook,
  type PersonalConnectorProps
} from '../../../src/shared/use-personal-connectors'
import type { Scope } from '../../../src/shared/office-connector-form'
import { MobileSegmentedControl } from '../components/controls/MobileSegmentedControl'
import { TextField } from '../components/composer-input/TextField'
import { ListGroup, ListRow, LIST_LEADING_INSET } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { Action, useWorkspaceStyles } from './WorkspaceControls'

type Props = Omit<PersonalConnectorProps, 'openAuthorization'> & { onClose: () => void }

const usePersonalConnectors = createPersonalConnectorsHook({ useEffect, useRef, useState })

export function WorkspacePersonalConnectors(props: Props) {
  const [scope, setScope] = useState<Scope>('personal')
  return <ConnectorPage key={scope} scope={scope} onScope={setScope} {...props} />
}

function ConnectorPage({
  onClose,
  scope,
  onScope,
  ...props
}: Props & { scope: Scope; onScope: (value: Scope) => void }) {
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const c = usePersonalConnectors(
    { ...props, openAuthorization: Linking.openURL },
    scope,
    useMobileTranslation()
  )
  return (
    <>
      <SheetHeader
        title={c.title}
        onClose={onClose}
        onBack={
          c.selected ? { label: c.back, disabled: c.busy, onPress: () => c.select() } : undefined
        }
      />
      <View style={styles.group}>
        <Text style={styles.meta}>{c.privacy}</Text>
        {!c.selected && (
          <MobileSegmentedControl
            tabs
            fill
            onSheet
            selected={scope}
            onSelect={onScope}
            segments={c.tabs}
          />
        )}
        {c.catalog &&
          (!c.selected ? (
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {c.providers.map(({ id: provider, detail, disabled, mail }) => {
                const Icon = mail ? Mail : Plug
                return (
                  <ListRow
                    key={provider}
                    title={c.names[provider]}
                    leading={<Icon size={20} color={colors.textSecondary} />}
                    subtitle={detail || undefined}
                    disabled={disabled || c.busy}
                    navigates={!disabled}
                    onPress={() => c.select(provider)}
                  />
                )
              })}
            </ListGroup>
          ) : !c.account ? (
            <>
              <Text style={styles.body}>{c.setup}</Text>
              {c.fields.map((field) => (
                <TextField
                  key={field.key}
                  label={field.label}
                  accessibilityLabel={field.label}
                  secureTextEntry={field.type === 'password'}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  importantForAutofill="no"
                  keyboardType={
                    field.pin ? 'number-pad' : field.type === 'email' ? 'email-address' : 'default'
                  }
                  maxLength={field.maxLength}
                  editable={!c.busy}
                  value={c.details[field.key]}
                  onChangeText={(value) => c.update(field.key, value)}
                />
              ))}
              <Action
                primary
                label={c.connectLabel}
                disabled={!c.valid || c.busy}
                onPress={c.connect}
              />
            </>
          ) : (
            <>
              <View style={styles.row}>
                <Text style={styles.body}>{c.account.detail}</Text>
                {!c.confirm && c.account.manage && (
                  <Action label={c.remove} disabled={c.busy} onPress={c.disconnect} />
                )}
              </View>
              {c.confirm ? (
                <>
                  <Text style={styles.body}>{c.removeHint}</Text>
                  <View style={styles.row}>
                    <Action
                      label={c.cancel}
                      disabled={c.busy}
                      onPress={() => c.setConfirm(false)}
                    />
                    <Action primary label={c.remove} disabled={c.busy} onPress={c.disconnect} />
                  </View>
                </>
              ) : c.account.unavailable ? (
                <Text style={styles.meta}>{c.disabled}</Text>
              ) : (
                <>
                  {c.google && (
                    <View style={styles.row}>
                      {c.account.sources.map((source) => (
                        <Action
                          key={source}
                          selected={c.source === source}
                          label={c.names[source]}
                          disabled={c.busy}
                          onPress={() => c.chooseSource(source)}
                        />
                      ))}
                    </View>
                  )}
                  <Text style={styles.meta}>{c.filterLabel}</Text>
                  <TextField
                    accessibilityLabel={c.filterLabel}
                    editable={!c.busy}
                    value={c.filter}
                    onChangeText={c.setFilter}
                    maxLength={160}
                    autoCapitalize="none"
                    autoComplete="off"
                  />
                  {c.questions && (
                    <>
                      <Text style={styles.meta}>{c.questionLabel}</Text>
                      <TextField
                        accessibilityLabel={c.questionLabel}
                        editable={!c.busy}
                        value={c.question}
                        onChangeText={c.setQuestion}
                        maxLength={1000}
                        autoComplete="off"
                      />
                    </>
                  )}
                  <Text style={styles.meta}>{c.notice}</Text>
                  <Action primary label={c.readLabel} disabled={c.busy} onPress={c.read} />
                </>
              )}
            </>
          ))}
        {c.busy && <ActivityIndicator accessibilityLabel={c.working} />}
        {!!c.error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {c.error}
          </Text>
        )}
        {!c.confirm && c.results && (
          <>
            {!!c.results.answer && (
              <Text selectable style={styles.body}>
                {c.results.answer}
              </Text>
            )}
            {c.results.answerFailed && <Text style={styles.meta}>{c.answerFailed}</Text>}
            {!c.results.items.length && <Text style={styles.meta}>{c.empty}</Text>}
            {c.results.items.map((item, index) => (
              <View style={styles.panel} key={item.id}>
                <Text selectable style={styles.body}>
                  {index + 1}. {item.title}
                </Text>
                {!!item.detail && (
                  <Text selectable style={styles.meta}>
                    {item.detail}
                  </Text>
                )}
                {!!item.excerpt && (
                  <Text selectable style={styles.body}>
                    {item.excerpt}
                  </Text>
                )}
              </View>
            ))}
          </>
        )}
      </View>
    </>
  )
}
