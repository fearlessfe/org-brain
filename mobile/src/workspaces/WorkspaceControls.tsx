import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { spacing, radii, type, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

const workspaceStylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  page: { flex: 1, backgroundColor: colors.groupedPage },
  grow: { flexGrow: 1 },
  list: { paddingHorizontal: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl },
  tabs: { marginHorizontal: spacing.lg },
  chat: { ...type.chatBody, color: colors.textPrimary },
  ownChat: { ...type.chatBody, color: colors.bgBase },
  stack: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  title: { fontSize: typography.titleSize, fontWeight: '600', color: colors.textPrimary },
  body: { fontSize: typography.bodySize, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textSecondary },
  error: { color: colors.statusRed },
  button: {
    maxWidth: '100%',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    backgroundColor: colors.bgRaised,
    borderRadius: radii.control
  },
  primary: { backgroundColor: colors.surfaceBright },
  primaryText: { color: colors.bgBase },
  selected: {
    borderWidth: 1,
    borderColor: colors.choiceBorder,
    backgroundColor: colors.choiceSelectedFill
  },
  disabled: { opacity: 0.5 },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '90%',
    padding: spacing.md,
    gap: spacing.sm,
    backgroundColor: colors.surfaceBright,
    borderRadius: radii.surface
  },
  composer: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xsm,
    gap: spacing.sm
  },
  modeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  modeTitle: { flex: 1, ...type.rowTitle, color: colors.textPrimary },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  messageField: { flex: 1, borderRadius: radii.floating, paddingVertical: 0 },
  editor: { minHeight: 160, maxHeight: 280 },
  group: { gap: spacing.sm },
  panel: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  imageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm
  },
  draftImageTile: {
    position: 'relative',
    width: 64,
    height: 64,
    borderRadius: radii.control,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised
  },
  draftImage: {
    width: 64,
    height: 64
  },
  draftImageRemove: {
    position: 'absolute',
    top: 2,
    right: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.7)'
  },
  draftImageRemoveText: {
    color: colors.onAccent,
    fontSize: 12,
    fontWeight: '600'
  },
  messageImage: {
    width: 140,
    height: 140,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised
  },
  imageFallback: {
    width: 140,
    height: 100,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm
  },
  imageModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.92)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
    gap: spacing.md
  },
  imageModalPicture: {
    width: '100%',
    height: '78%'
  }
}))

export function useWorkspaceStyles() {
  return useThemedStyles(workspaceStylesSheet)
}

export function Action({
  label,
  onPress,
  disabled = false,
  primary = false,
  selected = false
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  primary?: boolean
  selected?: boolean
}) {
  const styles = useWorkspaceStyles()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        primary && styles.primary,
        selected && styles.selected,
        disabled && styles.disabled
      ]}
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
