import { translate } from '@/i18n/i18n'
import type { NativeChatGitAccount } from '../../../../shared/rpc-contract/native-chat-secret-params'

export function NativeChatGitAccountLabel({ account }: { account: NativeChatGitAccount }) {
  return (
    <span className="text-sm wrap-anywhere">
      <bdi>{account.host}</bdi> · <bdi>{account.login}</bdi> ·{' '}
      {account.kind === 'token'
        ? translate('components.native-chat.secretView.gitToken', 'Git token')
        : translate('components.native-chat.secretView.gitPassword', 'Git password')}
    </span>
  )
}
