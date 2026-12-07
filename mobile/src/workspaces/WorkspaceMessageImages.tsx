import { useState } from 'react'
import { ActivityIndicator, Image, Modal, Pressable, Text, View } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import type { MessageImage, ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { valueOf } from './workspace-service'

function WorkspaceMessageImageTile({
  bridge,
  image,
  onOpen
}: {
  bridge: ProjectAssistantBridge
  image: MessageImage
  onOpen: (uri: string) => void
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const query = useQuery({
    queryKey: ['workspace-message-image', image.id],
    queryFn: () => valueOf(bridge.getMessageImage({ imageId: image.id })),
    staleTime: Infinity
  })
  if (query.error) {
    return (
      <View style={styles.imageFallback}>
        <Text style={styles.meta}>
          {t('projectAssistant.imageLoadFailed', 'Could not load image')}
        </Text>
      </View>
    )
  }
  if (!query.data) {
    return (
      <View style={styles.imageFallback}>
        <ActivityIndicator />
      </View>
    )
  }
  const uri = `data:${query.data.mediaType};base64,${query.data.data}`
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('projectAssistant.attachedImage', 'Attached image')}
      onPress={() => onOpen(uri)}
    >
      <Image source={{ uri }} style={styles.messageImage} resizeMode="cover" />
    </Pressable>
  )
}

export function WorkspaceMessageImages({
  bridge,
  images
}: {
  bridge: ProjectAssistantBridge
  images: readonly MessageImage[]
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const [previewUri, setPreviewUri] = useState<string | null>(null)
  return (
    <>
      <View style={styles.imageGrid}>
        {images.map((image) => (
          <WorkspaceMessageImageTile
            key={image.id}
            bridge={bridge}
            image={image}
            onOpen={setPreviewUri}
          />
        ))}
      </View>
      <Modal
        visible={previewUri !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewUri(null)}
      >
        <View style={styles.imageModalBackdrop}>
          {previewUri && (
            <Image
              source={{ uri: previewUri }}
              style={styles.imageModalPicture}
              resizeMode="contain"
            />
          )}
          <Action label={t('common.close', 'Close')} onPress={() => setPreviewUri(null)} />
        </View>
      </Modal>
    </>
  )
}
