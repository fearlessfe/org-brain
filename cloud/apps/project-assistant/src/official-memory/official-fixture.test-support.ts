import { OfficialMemoryConfigurationSchema } from './configuration.js'
export const officialConfig = OfficialMemoryConfigurationSchema.parse({
  coreUrl: 'http://core:8420',
  proxyUrl: 'http://proxy:8096',
  knowledgeUrl: 'http://hub:8424',
  coreKey: 'c'.repeat(32),
  adminUserKey: 'a'.repeat(32),
  knowledgeKey: 'k'.repeat(32),
  identitySeed: 's'.repeat(32),
  serviceId: 'default'
})
