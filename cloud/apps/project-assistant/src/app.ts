import { browserProviders, callbackPath } from './office-connectors/oauth.js'
import { googleCallbackPath } from './personal-connectors/google.js'
import { createDeliverableRoutes } from './deliverables/routes.js'
import { executionHostRoutes } from './http/execution-host.js'
import { createContributionRoutes } from './http/contribution-routes.js'
import { executionContextMcp } from './http/execution-context-mcp.js'
import { createOfficialMemoryControlRoutes } from './official-memory/control-routes.js'
import {
  API_PREFIX,
  WORK_ACTIVITY_HEADER,
  CapabilitiesSchema,
  ERROR_HTTP_STATUS,
  CONTRACT_VERSION
} from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { authenticatedOperationRoutes } from './http/authenticated-operation-routes.js'
import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { createAuthBoundary } from './http/auth-boundary.js'
import { createProjectDomainRoutes } from './http/project-domain-routes.js'
import type { ProjectAssistantBackend } from './backend.js'
import type { AuthEnvironment } from './http/auth-boundary.js'
import { createContextRoutes } from './http/context-routes.js'
import { createPlanRoutes } from './http/plan-routes.js'
import { createTurnRoutes } from './http/turn-routes.js'
import { createRealtimeNotificationRoutes } from './http/realtime-notifications.js'
import { createUserRequestRoutes } from './http/user-request-routes.js'

export function createApp(backend?: ProjectAssistantBackend) {
  const app = new Hono<AuthEnvironment>()
  app.get('/healthz', (c) =>
    c.json({ status: 'ok', service: 'project-assistant', contractVersion: CONTRACT_VERSION })
  )
  app.get(`${API_PREFIX}/capabilities`, (c) =>
    c.json(
      backend?.capabilities ??
        CapabilitiesSchema.parse({
          contractVersion: CONTRACT_VERSION,
          capabilitiesVersion: 1,
          model: { kind: 'unverified' },
          memory: { kind: 'unverified' },
          semanticRecall: { kind: 'unverified' },
          multiUser: { kind: 'unsupported', reason: 'MVP exposes one human participant' }
        })
    )
  )
  if (backend) {
    app.route('/', executionContextMcp(backend.executionContext))
    if (backend.deliverableObjects) app.route('/', backend.deliverableObjects)
    app.route('/', executionContextMcp(backend.localDispatchContext, '/room-cli/mcp'))
    app.post(API_PREFIX + '/room-cli/start', async (c) => {
      c.header('Cache-Control', 'no-store')
      const token = /^Bearer ([a-f0-9]{64})$/.exec(c.req.header('authorization') ?? '')?.[1]
      if (!token) return c.body(null, 401)
      const result = await backend.localDispatchContext.start(token)
      if (result.kind === 'error')
        return c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
      return c.json(result.value)
    })
    function bindCallback(
      route: string,
      codeKey: string,
      consume: (state: string, code: string) => Promise<string | null>
    ) {
      app.get(route, async (c) => {
        c.header('Cache-Control', 'no-store')
        c.header('Referrer-Policy', 'no-referrer')
        c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
        const code = await consume(
          c.req.query('state') ?? '',
          c.req.query(codeKey) ?? c.req.query('code') ?? ''
        )
        return code
          ? c.text(
              '请在 3 分钟内回到「连接器 → 个人」输入此确认码。请勿发到聊天中。\nEnter this code in Connectors → Personal within 3 minutes. Keep it out of chat.\n\n' +
                code
            )
          : c.text('授权未完成，请返回应用重试。 Connection incomplete. Try again in the app.', 400)
      })
    }
    if (backend.personalConnectors)
      bindCallback(googleCallbackPath, 'code', backend.personalConnectors.googleCallback)
    const office = backend.officeConnectors
    if (office)
      for (const provider of browserProviders) {
        bindCallback(
          callbackPath(provider),
          provider === 'dingtalk' ? 'authCode' : 'code',
          (state, code) => office.callback(provider, state, code)
        )
      }
    const authBoundary = createAuthBoundary({ verifier: backend.verifier })
    const work = authenticatedOperationRoutes(authBoundary)
    const activity = (request: Request) => request.headers.get(WORK_ACTIVITY_HEADER) === '1'
    work.route('listMyWork', OperationSchemas.listMyWork.input, (args, request) =>
      backend.personalWork.listMyWork({ ...args, activity: activity(request) })
    )
    work.route(
      'updateMyWork',
      OperationSchemas.updateMyWork.input,
      backend.personalWork.updateMyWork
    )
    work.route(
      'planReviewRequest',
      OperationSchemas.planReviewRequest.input,
      backend.personalWork.planReviewRequest
    )
    work.route('resolveWorkTarget', OperationSchemas.resolveWorkTarget.input, (args, request) =>
      backend.personalWork.resolveWorkTarget({ ...args, activity: activity(request) })
    )
    work.route(
      'getWorkCapabilities',
      OperationSchemas.getWorkCapabilities.input,
      async ({ identity }, request) => ({
        kind: 'ok' as const,
        value: {
          personalWork: 'personalWork' in backend,
          visibleMemory: 'visibleMemory' in backend,
          ...(activity(request) &&
            backend.personalWork.supportsActivity(identity.subject) && {
              workActivity: true
            })
        }
      })
    )
    work.route(
      'searchVisibleMemory',
      OperationSchemas.searchVisibleMemory.input,
      backend.visibleMemory.searchVisibleMemory
    )
    app.route('/', work.app)
    app.route('/', createDeliverableRoutes({ domain: backend.deliverables, authBoundary }))
    if (backend.officialControl)
      app.route(
        '/',
        createOfficialMemoryControlRoutes({ control: backend.officialControl, authBoundary })
      )
    app.route(
      '/',
      createUserRequestRoutes({
        officeConnectors: backend.officeConnectors,
        personalConnectors: backend.personalConnectors,
        secrets: backend.secrets,
        userRequests: backend.userRequests,
        authBoundary
      })
    )
    app.route(
      '/',
      createProjectDomainRoutes({
        domain: backend.domain,
        directory: backend.verifier.directory,
        authBoundary
      })
    )
    app.route('/', createContextRoutes({ domain: backend.context, authBoundary }))
    app.route('/', executionHostRoutes(backend.execution))
    app.route(
      '/',
      createContributionRoutes({
        domain: backend.contributions,
        directory: backend.verifier.directory,
        authBoundary
      })
    )
    app.route(
      '/',
      createPlanRoutes({ domain: backend.plans, execution: backend.execution, authBoundary })
    )
    app.route(
      '/',
      createTurnRoutes({ domain: backend.turns, authBoundary, verifier: backend.verifier })
    )
    app.route(
      '/',
      createRealtimeNotificationRoutes({ notifications: backend.notifications, authBoundary })
    )
    for (const operation of ['listProposals', 'resolveProposal']) {
      app.post(`${API_PREFIX}/operations/${operation}`, authBoundary, (c) =>
        c.json(
          {
            error: {
              code: 'unsupported-capability',
              message: 'Context extraction and proposals are not available',
              retryable: false
            }
          },
          501
        )
      )
    }
  }
  app.notFound((c) =>
    c.json({ error: { code: 'not-found', message: 'Route not available', retryable: false } }, 404)
  )
  app.onError((_error, c) =>
    c.json(
      { error: { code: 'service-unavailable', message: 'Service unavailable', retryable: true } },
      503
    )
  )
  return app
}
