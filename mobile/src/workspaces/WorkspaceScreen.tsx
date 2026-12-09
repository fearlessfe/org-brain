import { JieshengIntroduction } from './JieshengIntroduction'
import * as Linking from 'expo-linking'
import { Redirect, Stack, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProjectAssistantBridge, SessionSchema } from '@orca-cloud/project-assistant-contract'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceCatalog } from './WorkspaceCatalog'
import {
  claimInitialWorkspaceAuthCallback,
  subscribeWorkspaceAuthCallback
} from './workspace-auth-callback'
import { openWorkspaceService, valueOf } from './workspace-service'

type Session = ReturnType<typeof SessionSchema.parse>

function SignedIn({
  bridge,
  subject,
  pairedHostId,
  apiOrigin
}: {
  bridge: ProjectAssistantBridge
  subject: string
  pairedHostId: string
  apiOrigin: string
}) {
  const [cache] = useState(
    () =>
      new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { retry: false } } })
  )
  useEffect(() => () => cache.clear(), [cache])
  return (
    <QueryClientProvider client={cache}>
      <WorkspaceCatalog
        pairedHostId={pairedHostId}
        bridge={bridge}
        subject={subject}
        apiOrigin={apiOrigin}
      />
    </QueryClientProvider>
  )
}

function CallbackSignedInRedirect() {
  const router = useRouter()
  const [canPop] = useState(() => router.canGoBack())
  useEffect(() => {
    if (canPop) {
      router.back()
    }
  }, [canPop, router])
  return canPop ? null : <Redirect href="/" />
}

export function WorkspaceScreen({ pairedHostId }: { pairedHostId?: string }) {
  const device = useHostProfile(pairedHostId ?? '')
  const name = device?.name
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const keyboardPadding = useMobileSessionKeyboardLift(insets.bottom)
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
    const handleCallback = (url: string) => {
      void valueOf(client.acceptAuthCallback(url)).then(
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
      offCallback()
      off()
      client.dispose()
    }
  }, [retry])
  const signIn = async () => {
    if (!service || busy) {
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
  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <Stack.Screen
        options={{
          title: [t('home.cloudWorkspaces', 'Jiesheng'), name].filter(Boolean).join(' · '),
          headerShown: true
        }}
      />
      <View
        style={[styles.screen, keyboardPadding > 0 ? { paddingBottom: keyboardPadding } : null]}
      >
        {service === undefined ? (
          <ActivityIndicator />
        ) : service === null ? (
          <View style={styles.stack}>
            <Text style={styles.body}>
              {t(
                'home.workspaceServiceMissing',
                'The workspace service is not configured for this build.'
              )}
            </Text>
          </View>
        ) : session?.kind === 'signed-in' ? (
          pairedHostId ? (
            <SignedIn
              key={JSON.stringify([session.subject, pairedHostId, service.apiOrigin])}
              pairedHostId={pairedHostId}
              bridge={service.bridge}
              subject={session.subject}
              apiOrigin={service.apiOrigin}
            />
          ) : (
            <CallbackSignedInRedirect />
          )
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.stack}>
            {session ? (
              <>
                <Text style={styles.title}>
                  {t('projectAssistant.signInTitle', 'Sign in to Jiesheng')}
                </Text>
                <JieshengIntroduction />
                <TextField
                  label={t('projectAssistant.email', 'Email')}
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="email"
                />
                <TextField
                  label={t('projectAssistant.password', 'Password')}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  autoComplete="current-password"
                  onSubmitEditing={() => void signIn()}
                />
                <Action
                  primary
                  label={t('projectAssistant.signIn', 'Sign in')}
                  disabled={busy || !email.trim() || !password}
                  onPress={() => void signIn()}
                />
              </>
            ) : error ? (
              <Action
                label={t('common.retry', 'Retry')}
                onPress={() => setRetry((value) => value + 1)}
              />
            ) : (
              <ActivityIndicator />
            )}
            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
          </ScrollView>
        )}
      </View>
    </SafeAreaView>
  )
}
