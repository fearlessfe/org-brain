import {
  API_PREFIX,
  CapabilitiesSchema,
  CONTRACT_VERSION
} from '@orca-cloud/project-assistant-contract'
import { Hono } from 'hono'
import { createAuthBoundary } from './http/auth-boundary.js'
import { createProjectDomainRoutes } from './http/project-domain-routes.js'
import type { IdentityVerifier } from './identity/supabase-identity.js'
import type { ProjectDomain } from './project-domain/project-domain.js'

export function createApp(backend?: { domain: ProjectDomain; verifier: IdentityVerifier }) {
  const app = new Hono()
  app.get('/healthz', (c) =>
    c.json({ status: 'ok', service: 'project-assistant', contractVersion: CONTRACT_VERSION })
  )
  app.get(`${API_PREFIX}/capabilities`, (c) =>
    c.json(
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
    app.route(
      '/',
      createProjectDomainRoutes({
        domain: backend.domain,
        authBoundary: createAuthBoundary({ verifier: backend.verifier })
      })
    )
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
