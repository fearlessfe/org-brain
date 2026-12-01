import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatGitAccount } from '../../../../shared/rpc-contract/native-chat-secret-params'

export function NativeChatGitAccountLabel({ account }: { account: NativeChatGitAccount }) {
  const t = useTranslate()
  return (
    <span className="text-sm wrap-anywhere">
      <bdi>{account.host}</bdi> · <bdi>{account.login}</bdi> ·{' '}
      {account.kind === 'token'
        ? t('components.native-chat.secretView.gitToken', 'Git token')
        : t('components.native-chat.secretView.gitPassword', 'Git password')}
    </span>
  )
}
