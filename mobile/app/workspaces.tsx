import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback } from 'react'

// Email callbacks and links from older shells belong to the account-level tab.
export default function WorkspaceRedirect() {
  const router = useRouter()
  useFocusEffect(
    useCallback(() => {
      router.dismissTo({ pathname: '/', params: { tab: 'jiesheng' } })
    }, [router])
  )
  return null
}
