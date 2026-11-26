import {
  ContributionReviewOperations as ops,
  MEMBER_LABELS_HEADER
} from '@orca-cloud/project-assistant-contract'
import type { MiddlewareHandler } from 'hono'
import type { AuthEnvironment } from './auth-boundary.js'
import { authenticatedOperationRoutes } from './authenticated-operation-routes.js'
import type { AccountDirectory } from '../identity/account-directory.js'
import type { createContributionDomain } from '../project-domain/contribution-review.js'

export function createContributionRoutes(options: {
  domain: ReturnType<typeof createContributionDomain>
  directory?: AccountDirectory
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const { app, route } = authenticatedOperationRoutes(options.authBoundary)
  route('shareProjectRoom', ops.shareProjectRoom.input, options.domain.shareProjectRoom)
  route('getContributionReview', ops.getContributionReview.input, async (args, request) => {
    const result = await options.domain.getContributionReview(args)
    if (
      result.kind === 'error' ||
      !options.directory ||
      request.headers.get(MEMBER_LABELS_HEADER) !== '1'
    )
      return result
    const memberLabels = await options.directory.memberLabels(
      result.value.members,
      result.value.owner === args.identity.subject,
      request.signal
    )
    return { kind: 'ok', value: { ...result.value, memberLabels } }
  })
  route(
    'updateContributionReview',
    ops.updateContributionReview.input,
    options.domain.updateContributionReview
  )
  route(
    'listContributionHistory',
    ops.listContributionHistory.input,
    options.domain.listContributionHistory
  )
  return app
}
