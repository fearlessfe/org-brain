import { Image, Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceStyles } from './WorkspaceControls'
import type { PickedWorkspaceImage } from './workspace-image-picker'

export function WorkspaceDraftImageGrid({
  images,
  busy,
  onRemove
}: {
  images: readonly PickedWorkspaceImage[]
  busy: boolean
  onRemove: (imageId: string) => void
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  if (images.length === 0) {
    return null
  }
  return (
    <View style={styles.imageGrid}>
      {images.map((image) => (
        <View key={image.id} style={styles.draftImageTile}>
          <Image source={{ uri: image.previewUri }} style={styles.draftImage} resizeMode="cover" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('projectAssistant.removeImage', 'Remove image')}
            disabled={busy}
            onPress={() => onRemove(image.id)}
            style={styles.draftImageRemove}
          >
            <Text style={styles.draftImageRemoveText}>✕</Text>
          </Pressable>
        </View>
      ))}
    </View>
  )
}
