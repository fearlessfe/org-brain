import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import type { MiddlewareHandler } from 'hono'
import type { AuthEnvironment } from './auth-boundary.js'
import { authenticatedOperationRoutes } from './authenticated-operation-routes.js'
import type { createPlanWorkDomain } from '../project-domain/plan-work.js'
import type { createExecutionContext } from '../project-domain/execution-context.js'
import type { PlanDomain } from '../project-domain/plans.js'
import type { createProjectExecution } from '../project-domain/project-execution.js'

export function createPlanRoutes(options: {
  domain: PlanDomain &
    ReturnType<typeof createPlanWorkDomain> &
    Pick<ReturnType<typeof createExecutionContext>, 'connectExecutionAgent'>
  execution: ReturnType<typeof createProjectExecution>
  authBoundary: MiddlewareHandler<AuthEnvironment>
}) {
  const { app, route } = authenticatedOperationRoutes(options.authBoundary)
  route(
    'connectExecutionAgent',
    OperationSchemas.connectExecutionAgent.input,
    options.domain.connectExecutionAgent
  )
  route(
    'pairExecutionHost',
    OperationSchemas.pairExecutionHost.input,
    options.execution.pairExecutionHost
  )
  route(
    'revokeExecutionHost',
    OperationSchemas.revokeExecutionHost.input,
    options.execution.revokeExecutionHost
  )
  route(
    'listExecutionHosts',
    OperationSchemas.listExecutionHosts.input,
    options.execution.listExecutionHosts
  )
  route(
    'dispatchPlanExecution',
    OperationSchemas.dispatchPlanExecution.input,
    options.execution.dispatchPlanExecution
  )
  route(
    'getPlanExecution',
    OperationSchemas.getPlanExecution.input,
    options.execution.getPlanExecution
  )
  route(
    'setPlanCheckout',
    OperationSchemas.setPlanCheckout.input,
    options.execution.setPlanCheckout
  )
  route('getPlanWork', OperationSchemas.getPlanWork.input, options.domain.getPlanWork)
  route('updatePlanWork', OperationSchemas.updatePlanWork.input, options.domain.updatePlanWork)
  route('listPlans', OperationSchemas.listPlans.input, options.domain.listPlans)
  route(
    'listPlanVersions',
    OperationSchemas.listPlanVersions.input,
    options.domain.listPlanVersions
  )
  route('getPlanVersion', OperationSchemas.getPlanVersion.input, options.domain.getPlanVersion)
  return app
}
