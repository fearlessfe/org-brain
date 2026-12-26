import * as Linking from 'expo-linking'
import { LockKeyhole, Mail } from 'lucide-react-native'
import { Activity, useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectAssistantBridge, SessionSchema } from '@orca-cloud/project-assistant-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import { ListGroup } from '../components/list/ListGroup'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { JieshengIntroduction } from './JieshengIntroduction'
import { JieshengMark } from './JieshengMark'
import { WorkspaceComputerProvider } from './WorkspaceComputer'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceCatalog } from './WorkspaceCatalog'
import {
  claimInitialWorkspaceAuthCallback,
  subscribeWorkspaceAuthCallback
} from './workspace-auth-callback'
import { openWorkspaceService, valueOf } from './workspace-service'

type Session = ReturnType<typeof SessionSchema.parse>

type ScreenProps = {
  active: boolean
  hosts: readonly HostProfile[]
  onPair: () => void
  onProjectOpenChange: (open: boolean) => void
}

function SignedIn({
  bridge,
  session,
  apiOrigin,
  active,
  hosts,
  onPair,
  onProjectOpenChange
}: ScreenProps & {
  bridge: ProjectAssistantBridge
  session: Extract<Session, { kind: 'signed-in' }>
  apiOrigin: string
}) {
  const [cache] = useState(
    () =>
      new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { retry: false } } })
  )
  useEffect(() => () => cache.clear(), [cache])
  return (
    <QueryClientProvider client={cache}>
      <Activity mode={active ? 'visible' : 'hidden'}>
        <WorkspaceComputerProvider hosts={hosts} onPair={onPair}>
          <WorkspaceCatalog
            bridge={bridge}
            subject={session.subject}
            email={session.email}
            apiOrigin={apiOrigin}
            onProjectOpenChange={onProjectOpenChange}
          />
        </WorkspaceComputerProvider>
      </Activity>
    </QueryClientProvider>
  )
}

export function WorkspaceScreen(props: ScreenProps) {
  const styles = useWorkspaceStyles()
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { bottom } = useSafeAreaInsets()
  const keyboardLift = useMobileSessionKeyboardLift(bottom)
  const [service, setService] = useState<ReturnType<typeof openWorkspaceService>>()
  const [retry, setRetry] = useState(0)
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const client = openWorkspaceService()
    setService(client)
    if (!client) {
      return
    }
    let current = true
    setError('')
    const off = client.bridge.onSessionChanged(setSession)
    void valueOf(client.bridge.getSession({})).then(
      (value) => {
        if (current) {
          setSession(value)
        }
      },
      (cause) => {
        if (current) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }
    )
    return () => {
      current = false
      off()
      client.dispose()
    }
  }, [retry])
  useEffect(() => {
    if (!service || !props.active) {
      return
    }
    let current = true
    const handleCallback = (url: string) => {
      void valueOf(service.acceptAuthCallback(url)).then(
        (value) => {
          if (current) {
            setSession(value)
            setError('')
          }
        },
        (cause) => {
          if (current) {
            setError(cause instanceof Error ? cause.message : String(cause))
          }
        }
      )
    }
    const offCallback = subscribeWorkspaceAuthCallback(handleCallback)
    void Linking.getInitialURL()
      .then((url) => {
        if (current && url && claimInitialWorkspaceAuthCallback(url)) {
          handleCallback(url)
        }
      })
      .catch(() => {})
    return () => {
      current = false
      offCallback()
    }
  }, [service, props.active])
  const signIn = async () => {
    if (!service || busy || !email.trim() || !password) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await valueOf(service.bridge.signIn({ email: email.trim(), password }))
      setPassword('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const errorMessage = error ? (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  ) : null
  return (
    <View style={[styles.page, keyboardLift > 0 && { paddingBottom: bottom + keyboardLift }]}>
      {service === undefined ? (
        <ActivityIndicator />
      ) : service === null ? (
        <MobileStateView
          iconElement={<JieshengMark size={56} />}
          title={t('home.cloudWorkspaces', 'Jiesheng')}
          message={t(
            'home.workspaceServiceMissing',
            'The workspace service is not configured for this build.'
          )}
        />
      ) : session?.kind === 'signed-in' ? (
        <SignedIn
          {...props}
          key={JSON.stringify([session.subject, service.apiOrigin])}
          session={session}
          bridge={service.bridge}
          apiOrigin={service.apiOrigin}
        />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.signIn}>
          {session ? (
            <JieshengIntroduction>
              <ListGroup>
                <TextField
                  leading={<Mail size={18} color={colors.textSecondary} />}
                  placeholder={t('projectAssistant.email', 'Email')}
                  accessibilityLabel={t('projectAssistant.email', 'Email')}
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="email"
                />
                <TextField
                  leading={<LockKeyhole size={18} color={colors.textSecondary} />}
                  placeholder={t('projectAssistant.password', 'Password')}
                  accessibilityLabel={t('projectAssistant.password', 'Password')}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoComplete="current-password"
                  onSubmitEditing={() => void signIn()}
                />
              </ListGroup>
              {errorMessage}
              <SheetPrimaryButton
                busy={busy}
                label={t('projectAssistant.signIn', 'Sign in')}
                disabled={busy || !email.trim() || !password}
                onPress={() => void signIn()}
              />
            </JieshengIntroduction>
          ) : error ? (
            <>
              {errorMessage}
              <Action
                label={t('common.retry', 'Retry')}
                onPress={() => setRetry((value) => value + 1)}
              />
            </>
          ) : (
            <ActivityIndicator />
          )}
        </ScrollView>
      )}
    </View>
  )
}
