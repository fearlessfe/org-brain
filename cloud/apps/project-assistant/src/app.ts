import {
  API_PREFIX,
  CapabilitiesSchema,
  CONTRACT_VERSION
} from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { createAuthBoundary } from './http/auth-boundary.js'
import { createProjectDomainRoutes } from './http/project-domain-routes.js'
import type { ProjectAssistantBackend } from './backend.js'
import type { AuthEnvironment } from './http/auth-boundary.js'
import { createContextRoutes } from './http/context-routes.js'
import { createPlanRoutes } from './http/plan-routes.js'
import { createTurnRoutes } from './http/turn-routes.js'
import { createRealtimeNotificationRoutes } from './http/realtime-notifications.js'
import { createSecretRoutes } from './http/secret-routes.js'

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
    if (backend.memoryPanel) app.route('/', backend.memoryPanel)
    const authBoundary = createAuthBoundary({ verifier: backend.verifier })
    app.route('/', createSecretRoutes({ secrets: backend.secrets, authBoundary }))
    app.route('/', createProjectDomainRoutes({ domain: backend.domain, authBoundary }))
    app.route('/', createContextRoutes({ domain: backend.context, authBoundary }))
    app.route('/', createPlanRoutes({ domain: backend.plans, authBoundary }))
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
