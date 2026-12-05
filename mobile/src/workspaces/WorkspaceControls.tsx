import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { spacing, radii, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

const workspaceStylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  stack: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  title: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  body: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { color: colors.statusRed },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    backgroundColor: colors.bgRaised,
    borderRadius: radii.control
  },
  primary: { backgroundColor: colors.surfaceBright },
  primaryText: { color: colors.bgBase },
  disabled: { opacity: 0.5 },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '90%',
    padding: spacing.md,
    backgroundColor: colors.chatUserSurface,
    borderRadius: radii.control
  },
  composer: {
    padding: spacing.md,
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  group: { gap: spacing.sm }
}))

export function useWorkspaceStyles() {
  return useThemedStyles(workspaceStylesSheet)
}

export function Action({
  label,
  onPress,
  disabled = false,
  primary = false
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  primary?: boolean
}) {
  const styles = useWorkspaceStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, primary && styles.primary, disabled && styles.disabled]}
    >
      <Text style={[styles.body, primary && styles.primaryText]}>{label}</Text>
    </Pressable>
  )
}

export function QueryFeedback({
  query
}: {
  query: { isPending: boolean; error: Error | null; refetch(): unknown }
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  if (query.error) {
    return (
      <View style={styles.group}>
        <Text accessibilityRole="alert" style={styles.error}>
          {query.error.message}
        </Text>
        <Action label={t('common.retry', 'Retry')} onPress={() => void query.refetch()} />
      </View>
    )
  }
  return query.isPending ? <ActivityIndicator /> : null
}
