import { ContributionReviewOperations as ops } from '@orca-cloud/project-assistant-contract'
import type { MiddlewareHandler } from 'hono'
import type { AuthEnvironment } from './auth-boundary.js'
import { authenticatedOperationRoutes } from './authenticated-operation-routes.js'
import type { createContributionDomain } from '../project-domain/contribution-review.js'

export function createContributionRoutes(options: {
  domain: ReturnType<typeof createContributionDomain>
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const { app, route } = authenticatedOperationRoutes(options.authBoundary)
  route('shareProjectRoom', ops.shareProjectRoom.input, options.domain.shareProjectRoom)
  route(
    'getContributionReview',
    ops.getContributionReview.input,
    options.domain.getContributionReview
  )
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
