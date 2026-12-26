import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { serifFontFamily } from '../theme/mobile-serif-font'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { JieshengMark } from './JieshengMark'

export function JieshengIntroduction({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(sheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.content}>
      <View style={styles.intro}>
        <JieshengMark size={80} />
        <Text accessibilityRole="header" style={styles.title}>
          {t('projectAssistant.signInTitle', 'Sign in to Jiesheng')}
        </Text>
        <Text style={styles.slogan}>
          {t('projectAssistant.brandSlogan', 'Agents remember the story behind your team’s work.')}
        </Text>
      </View>
      <View style={styles.form}>{children}</View>
      <Text style={styles.origin}>
        {t(
          'projectAssistant.nameOrigin',
          'Jiesheng means “knotting cords.” The name comes from the Book of Changes (Xici II): “上古结绳而治，后世圣人易之以书契”.'
        )}
      </Text>
    </View>
  )
}

const sheet = themedStyleSheet((colors) => ({
  content: { width: '100%', maxWidth: 440, alignSelf: 'center', gap: spacing.xxl },
  intro: { alignItems: 'center', gap: spacing.sm },
  title: { ...type.pageTitle, color: colors.textPrimary, textAlign: 'center' },
  slogan: { ...type.body, color: colors.textSecondary, textAlign: 'center' },
  form: { gap: spacing.lg },
  origin: {
    ...type.footnote,
    fontFamily: serifFontFamily,
    textAlign: 'center',
    color: colors.textSecondary,
    paddingHorizontal: spacing.lg
  }
}))
