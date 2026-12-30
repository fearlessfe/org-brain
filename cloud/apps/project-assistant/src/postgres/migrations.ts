import { readFileSync } from 'node:fs'

export type Migration = {
  version: number
  name: string
  checksum: string
  sql: string
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'project-domain',
    checksum: 'e941c66ccf12ca7bdef5e352befff4b17076138b8ed528c1fdf786da1ce0edbf',
    sql: readFileSync(new URL('./sql/001-project-domain.sql', import.meta.url), 'utf8')
  },
  {
    version: 2,
    name: 'generation',
    checksum: 'fa51180a18a6560adaf6c8d123ca7dcf83a2267888afeae409d28a78f5c2091c',
    sql: readFileSync(new URL('./sql/002-generation.sql', import.meta.url), 'utf8')
  },
  {
    version: 3,
    name: 'project-context',
    checksum: '8067bc7789d703550303b77826471274f6ca59fd901179eef12f49471b7c410b',
    sql: readFileSync(new URL('./sql/003-project-context.sql', import.meta.url), 'utf8')
  },
  {
    version: 4,
    name: 'project-notifications',
    checksum: 'd1390dc6c192c58fc46c11f202a6701cfd61f6a2c4680d54151669f9047db487',
    sql: readFileSync(new URL('./sql/004-project-notifications.sql', import.meta.url), 'utf8')
  },
  {
    version: 5,
    name: 'project-memory',
    checksum: '19bb54f397505134fd148cfc80e4d0b76d7c5eae86d7c4401a33e91646942f68',
    sql: readFileSync(new URL('./sql/005-project-memory.sql', import.meta.url), 'utf8')
  },
  {
    version: 6,
    name: 'project-plans',
    checksum: '25cec805cb24cd7cbdb35c58b6d3419163f8bd086125bb3f55ce394c54ba4980',
    sql: readFileSync(new URL('./sql/006-project-plans.sql', import.meta.url), 'utf8')
  },
  {
    version: 7,
    name: 'context-proposals',
    checksum: '20790c497fb7bf6aa27f3ad80c4fd266f123cd65110c3e205dd2d5f4e89ec97b',
    sql: readFileSync(new URL('./sql/007-context-proposals.sql', import.meta.url), 'utf8')
  },
  {
    version: 8,
    name: 'extraction-completion',
    checksum: '6d21addbd79183bdd73ecdb3487bbbda5a1176aa28b742c87e144e8dc2d4a890',
    sql: readFileSync(new URL('./sql/008-extraction-completion.sql', import.meta.url), 'utf8')
  },
  {
    version: 9,
    name: 'discussion-memory',
    checksum: '36a5d6b54e83cd2eae065c7cee64a65809cec71fd937d872d2e63fc2d5e2f869',
    sql: readFileSync(new URL('./sql/009-discussion-memory.sql', import.meta.url), 'utf8')
  },
  {
    version: 10,
    name: 'default-room',
    checksum: 'fa8f7493f0e4b9613a3a82de992f73babf4ceb66d9b51c20096651f21b824a76',
    sql: readFileSync(new URL('./sql/010-default-room.sql', import.meta.url), 'utf8')
  },
  {
    version: 11,
    name: 'workspace-agent',
    checksum: '5a99af06fcb5b65ce8570b9da3af4a8a4519c765b7bc29968a5c07b2d7bf16e0',
    sql: readFileSync(new URL('./sql/011-workspace-agent.sql', import.meta.url), 'utf8')
  },
  {
    version: 12,
    name: 'workspace-memory',
    checksum: '87dba9a61ea0f2b347d2a2867066ee10f461e0de73d286acdf9622eb72819356',
    sql: readFileSync(new URL('./sql/012-workspace-memory.sql', import.meta.url), 'utf8')
  },
  {
    version: 13,
    name: 'cloud-secrets',
    checksum: '3c80983f8acd4b593f0670cfff9abf51a7e2c6e1788619b2128e3399b14b04ac',
    sql: readFileSync(new URL('./sql/013-cloud-secrets.sql', import.meta.url), 'utf8')
  },
  {
    version: 14,
    name: 'credential-identities',
    checksum: '646803299a380a913a542e62fb6977a93e8568a7bddebc0c6f1833893191c5f0',
    sql: readFileSync(new URL('./sql/014-credential-identities.sql', import.meta.url), 'utf8')
  },
  {
    version: 15,
    name: 'conversation-checkpoints',
    checksum: 'b92efe6297762803cf5e3c12bc183eb145e27da958c3d1f6c5d6a5af8e50fe75',
    sql: readFileSync(new URL('./sql/015-conversation-checkpoints.sql', import.meta.url), 'utf8')
  },
  {
    version: 16,
    name: 'discussion-history',
    checksum: '6147aaa8eddd38f2253252c7e4a63ed3a9de830e490ec5c44a9d4803dad2d7ae',
    sql: readFileSync(new URL('./sql/016-discussion-history.sql', import.meta.url), 'utf8')
  },
  {
    version: 17,
    name: 'final-model-requests',
    checksum: '0f47fae5908776a9c7bf2362b4b2d2147d0df833f5d672cea6dcf88276789b64',
    sql: readFileSync(new URL('./sql/017-final-model-requests.sql', import.meta.url), 'utf8')
  },
  {
    version: 18,
    name: 'official-agent-memory',
    checksum: '9c5b0596b1b8dd093fadb2a5963de4ad1a63824133456c64005994593d136cd6',
    sql: readFileSync(new URL('./sql/018-official-agent-memory.sql', import.meta.url), 'utf8')
  },
  {
    version: 19,
    name: 'tencent-memory-only',
    checksum: 'd2641c497f59cdaa184cad758fb74897959d8e9d8999ee13743f5069200fccb9',
    sql: readFileSync(new URL('./sql/019-tencent-memory-only.sql', import.meta.url), 'utf8')
  },
  {
    version: 20,
    name: 'stock-tencent-proxy',
    checksum: '55ac819534f8bb5a4e8b8ed0ae296925b85e25154392ed83af80bf4b86a9e7ac',
    sql: readFileSync(new URL('./sql/020-stock-tencent-proxy.sql', import.meta.url), 'utf8')
  },
  {
    version: 21,
    name: 'user-requests',
    checksum: '56e16aefcf7faaa0a7dcb9782060ef7f81427038d49e953d43495db13fd54f73',
    sql: readFileSync(new URL('./sql/021-user-requests.sql', import.meta.url), 'utf8')
  },
  {
    version: 22,
    name: 'code-graph-bindings',
    checksum: 'b526913ad3d068a8297a0dc66a3e14acd7da7f9d75c06a0aa691d658324198a0',
    sql: readFileSync(new URL('./sql/022-code-graph-bindings.sql', import.meta.url), 'utf8')
  },
  {
    version: 23,
    name: 'plan-work',
    checksum: '08d7060be669fc322fd09878348bfe1d37cb765cea93a45754789c14027324a8',
    sql: readFileSync(new URL('./sql/023-plan-work.sql', import.meta.url), 'utf8')
  },
  {
    version: 24,
    name: 'execution-context-grants',
    checksum: '148e81c84333efaa0972cc3f92ef9bc4d4b39ec61a190095f108d0be260fde97',
    sql: readFileSync(new URL('./sql/024-execution-context-grants.sql', import.meta.url), 'utf8')
  },
  {
    version: 25,
    name: 'project-execution',
    checksum: 'c2bb0b334ea3def795a248c12fda714c7d3fd1f4cb37bf3bc62cf49594689f14',
    sql: readFileSync(new URL('./sql/025-project-execution.sql', import.meta.url), 'utf8')
  },
  {
    version: 26,
    name: 'contribution-review',
    checksum: '137f83d377980a1ce9d510e729c2637c0e72da0f862e4a2fa31cc302f8cb4777',
    sql: readFileSync(new URL('./sql/026-contribution-review.sql', import.meta.url), 'utf8')
  },
  {
    version: 27,
    name: 'execution-host-capabilities',
    checksum: '7e6b342fe62e88e8d791097ef470d2e6eb4e42b4b3d9705f416dde9a298d8e68',
    sql: readFileSync(new URL('./sql/027-execution-host-capabilities.sql', import.meta.url), 'utf8')
  },
  {
    version: 28,
    name: 'execution-checkout',
    checksum: 'c605f5c9e74188646fea0f9f6f885a5b2e37a0068a681140c7985a3cee1c6b16',
    sql: readFileSync(new URL('./sql/028-execution-checkout.sql', import.meta.url), 'utf8')
  },
  {
    version: 29,
    name: 'execution-git-delivery',
    checksum: 'ef14201810c66885ee80925539261f02771c0d31abce1435e5d41f6d66f77a7c',
    sql: readFileSync(new URL('./sql/029-execution-git-delivery.sql', import.meta.url), 'utf8')
  },
  {
    version: 30,
    name: 'contribution-drafts',
    checksum: 'bc5f712f5ca1f6825f9db0bd1640ac84f6551f470b77b08958eefbfda5866758',
    sql: readFileSync(new URL('./sql/030-contribution-drafts.sql', import.meta.url), 'utf8')
  },
  {
    version: 31,
    name: 'dispatch-checkout',
    checksum: '1650f2fecc9c9c52ec2a8438bb1fab101b00041341bf4e72625625c6344d90da',
    sql: readFileSync(new URL('./sql/031-dispatch-checkout.sql', import.meta.url), 'utf8')
  },
  {
    version: 32,
    name: 'checkpoint-retry',
    checksum: '6b211106a0d1192a53c43c7c509fb90577d6e575e0039b287301ced92e957b82',
    sql: readFileSync(new URL('./sql/032-checkpoint-retry.sql', import.meta.url), 'utf8')
  },
  {
    version: 33,
    name: 'pi-execution-agent',
    checksum: 'b553e4823bf9d5158b7a813710e59fef122299db0141e636a221dcb032b60e61',
    sql: readFileSync(new URL('./sql/033-pi-execution-agent.sql', import.meta.url), 'utf8')
  },
  {
    version: 34,
    name: 'pi-room-queue',
    checksum: '2cb3ead42a7e3c0ea6f54644768233b8a9704af169b72e16ff85ad17dde29d66',
    sql: readFileSync(new URL('./sql/034-pi-room-queue.sql', import.meta.url), 'utf8')
  },
  {
    version: 35,
    name: 'workspace-repositories',
    checksum: 'bdc1d0398a944807b30564879ad8b33b1f96c367c2ea9034ae6f10dfa9c64479',
    sql: readFileSync(new URL('./sql/035-workspace-repositories.sql', import.meta.url), 'utf8')
  },
  {
    version: 36,
    name: 'room-cli-runs',
    checksum: '0c187af0ecbcfdb163bb896dba4307f05c03796e096092f5a0ec8e91968ac1b9',
    sql: readFileSync(new URL('./sql/036-room-cli-runs.sql', import.meta.url), 'utf8')
  },
  {
    version: 37,
    name: 'room-cli-stages',
    checksum: 'a354b80c83ca37d35974fcc6209b32ef1ef7e7f35b2d88e8c39525ce8cd0a37d',
    sql: readFileSync(new URL('./sql/037-room-cli-stages.sql', import.meta.url), 'utf8')
  },
  {
    version: 38,
    name: 'message-images',
    checksum: 'e0493ef968741bf8a143d79e7fc40db804c2433b453ba3724e14bbcb7445d682',
    sql: readFileSync(new URL('./sql/038-message-images.sql', import.meta.url), 'utf8')
  },
  {
    version: 39,
    name: 'workspace-repository-items',
    checksum: '889ec46a58ffcf4626493267c35cae99655700980811900672997194e01edfa9',
    sql: readFileSync(new URL('./sql/039-workspace-repository-items.sql', import.meta.url), 'utf8')
  },
  {
    version: 40,
    name: 'member-execution-hosts',
    checksum: '6071714a64a983a395bcd28e500f291f2cd86fbef03ed59a5fd074538770a4c2',
    sql: readFileSync(new URL('./sql/040-member-execution-hosts.sql', import.meta.url), 'utf8')
  },
  {
    version: 41,
    name: 'local-agent-dispatches',
    checksum: '6889e1fe1a3dbd2071b4dd7f85ab3b86d99eb0b341ba94006072f3f0c59047cc',
    sql: readFileSync(new URL('./sql/041-local-agent-dispatches.sql', import.meta.url), 'utf8')
  },
  {
    version: 42,
    name: 'retire-legacy-room-cli-and-repositories',
    checksum: 'a1dc85b47932e1d789b21aa500fc5e08a6d7c42ddf1bfaa1869ab7f6d53ba1e9',
    sql: readFileSync(
      new URL('./sql/042-retire-legacy-room-cli-and-repositories.sql', import.meta.url),
      'utf8'
    )
  },
  {
    version: 43,
    name: 'local-dispatch-audit-immutable',
    checksum: '0d65c43cdb35504cf5b68515c519794721642f64f1b56453650d7f846076107f',
    sql: readFileSync(
      new URL('./sql/043-local-dispatch-audit-immutable.sql', import.meta.url),
      'utf8'
    )
  },
  {
    version: 44,
    name: 'project-deliverables',
    checksum: '8458a4608380710926e740c5b12a7b376f3813a8f66b912e5abe5f47a857e2b3',
    sql: readFileSync(new URL('./sql/044-project-deliverables.sql', import.meta.url), 'utf8')
  },
  {
    version: 45,
    name: 'plan-agent-verification',
    checksum: '3402e02da1a28a346937a0d1b4161b0e5988d3acf945de762c78e0445d9a4628',
    sql: readFileSync(new URL('./sql/045-plan-agent-verification.sql', import.meta.url), 'utf8')
  },
  {
    version: 46,
    name: 'parallel-delivery',
    checksum: 'b78289b883de596f8e7eab2caee03e5dca7d4097f5990de2b27a2682670a13b2',
    sql: readFileSync(new URL('./sql/046-parallel-delivery.sql', import.meta.url), 'utf8')
  },
  {
    version: 47,
    name: 'temporary-room-dispatch',
    checksum: '20eaf2cce64bbd3c93c86746a80775a242bdd95a6ca4fde366ef40ecbb8e51d4',
    sql: readFileSync(new URL('./sql/047-temporary-room-dispatch.sql', import.meta.url), 'utf8')
  },
  {
    version: 48,
    name: 'personal-connectors',
    checksum: '6c1ad8948b271e5bb84dca583d8baad939153f40b5cdab23075932d788e554b9',
    sql: readFileSync(new URL('./sql/048-personal-connectors.sql', import.meta.url), 'utf8')
  },
  {
    version: 49,
    name: 'office-connectors',
    checksum: '76ad3c510c4bfdc0d19c7702bdc9e2eb0fb101b05eb6dea5975ccda6f73119cb',
    sql: readFileSync(new URL('./sql/049-office-connectors.sql', import.meta.url), 'utf8')
  },
  {
    version: 50,
    name: 'project-directory',
    checksum: 'cb38108e49e33d1ddb846256cd1d6c28d1e5c361c26d1028cd9d057ce8303854',
    sql: readFileSync(new URL('./sql/050-project-directory.sql', import.meta.url), 'utf8')
  },
  {
    version: 51,
    name: 'plan-role-generations',
    checksum: '4e4078ae4ead8029ab57a2762bcab6ed78e6339ad35e48ef0985ebb62a95bdc0',
    sql: readFileSync(new URL('./sql/051-plan-role-generations.sql', import.meta.url), 'utf8')
  },
  {
    version: 52,
    name: 'personal-work',
    checksum: 'a1162c262dfcc66a7a960895e0117146abd2f0b77bf2fad88270f4dd84199ae4',
    sql: readFileSync(new URL('./sql/052-personal-work.sql', import.meta.url), 'utf8')
  }
]
