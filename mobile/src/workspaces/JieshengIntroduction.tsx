import { Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { styles } from './WorkspaceControls'

export function JieshengIntroduction() {
  const t = useMobileTranslation()
  return (
    <>
      <Text style={styles.body}>
        {t('projectAssistant.brandSlogan', 'Agents remember the story behind your team’s work.')}
      </Text>
      <Text style={styles.meta}>
        {t(
          'projectAssistant.nameOrigin',
          'Jiesheng means “knotting cords.” The name comes from the Book of Changes (Xici II): “上古结绳而治，后世圣人易之以书契”.'
        )}
      </Text>
    </>
  )
}
