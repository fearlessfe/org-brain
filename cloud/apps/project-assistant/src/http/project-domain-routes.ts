import { clientResponseParts } from './client-response-parts.js'
import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  LOCAL_DISPATCH_HEADER,
  MEMBER_LABELS_HEADER,
  OperationSchemas,
  RESPONSE_PARTS_HEADER,
  USER_REQUESTS_HEADER,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'
import type { AccountDirectory } from '../identity/account-directory.js'
import type { ProjectDomain } from '../project-domain/project-domain.js'

type DomainEnvironment = { Variables: { identity: Identity } }

export function createProjectDomainRoutes(options: {
  domain: ProjectDomain
  directory?: Pick<AccountDirectory, 'memberLabels'>
  authBoundary: MiddlewareHandler<DomainEnvironment>
}) {
  const app = new Hono<DomainEnvironment>()
  function route<Input, Output>(
    operation: string,
    schema: ZodType<Input>,
    run: (args: { identity: Identity; input: Input }, request: Request) => Promise<Result<Output>>
  ) {
    app.post(`${API_PREFIX}/operations/${operation}`, options.authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success)
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      const result = await run({ identity: c.get('identity'), input: parsed.data }, c.req.raw)
      if (result.kind === 'ok' && operation === 'listMessages') {
        const page = OperationSchemas.listMessages.output.parse(result.value)
        return c.json({
          ...page,
          items: page.items.map(({ parts, ...message }) => ({
            ...message,
            ...(c.req.header(RESPONSE_PARTS_HEADER) === '1' && parts
              ? {
                  parts: clientResponseParts(
                    parts,
                    c.req.header(USER_REQUESTS_HEADER),
                    c.req.header(LOCAL_DISPATCH_HEADER)
                  )
                }
              : {})
          }))
        })
      }
      return result.kind === 'ok'
        ? c.json(result.value)
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('listProjects', OperationSchemas.listProjects.input, options.domain.listProjects)
  route('createProject', OperationSchemas.createProject.input, options.domain.createProject)
  route('updateProject', OperationSchemas.updateProject.input, options.domain.updateProject)
  route(
    'listProjectRepositories',
    OperationSchemas.listProjectRepositories.input,
    options.domain.listProjectRepositories
  )
  route(
    'updateProjectRepositoryItems',
    OperationSchemas.updateProjectRepositoryItems.input,
    options.domain.updateProjectRepositoryItems
  )
  route('listProjectMembers', OperationSchemas.listProjectMembers.input, async (args, request) => {
    const result = await options.domain.listProjectMembers(args)
    if (
      result.kind === 'error' ||
      !options.directory ||
      request.headers.get(MEMBER_LABELS_HEADER) !== '1'
    )
      return result
    const canViewMemberEmails =
      result.value.owner === args.identity.subject ||
      result.value.myRole === 'owner' ||
      result.value.myRole === 'maintainer'
    const memberLabels = await options.directory.memberLabels(
      result.value.members.map((member) => member.subject),
      canViewMemberEmails,
      request.signal
    )
    return { kind: 'ok', value: { ...result.value, memberLabels } }
  })
  route(
    'updateProjectMemberRole',
    OperationSchemas.updateProjectMemberRole.input,
    options.domain.updateProjectMemberRole
  )
  route(
    'removeProjectMember',
    OperationSchemas.removeProjectMember.input,
    options.domain.removeProjectMember
  )
  route(
    'createProjectInvitation',
    OperationSchemas.createProjectInvitation.input,
    options.domain.createProjectInvitation
  )
  route(
    'listProjectInvitations',
    OperationSchemas.listProjectInvitations.input,
    options.domain.listProjectInvitations
  )
  route(
    'revokeProjectInvitation',
    OperationSchemas.revokeProjectInvitation.input,
    options.domain.revokeProjectInvitation
  )
  route(
    'acceptProjectInvitation',
    OperationSchemas.acceptProjectInvitation.input,
    options.domain.acceptProjectInvitation
  )
  route(
    'listProjectRoomMembers',
    OperationSchemas.listProjectRoomMembers.input,
    async (args, request) => {
      const result = await options.domain.listProjectRoomMembers(args)
      if (
        result.kind === 'error' ||
        !options.directory ||
        request.headers.get(MEMBER_LABELS_HEADER) !== '1'
      )
        return result
      const membersResult = await options.domain.listProjectMembers({
        identity: args.identity,
        input: { projectId: args.input.projectId }
      })
      const canViewMemberEmails =
        membersResult.kind === 'ok' &&
        (membersResult.value.owner === args.identity.subject ||
          membersResult.value.myRole === 'owner' ||
          membersResult.value.myRole === 'maintainer')
      const memberLabels = await options.directory.memberLabels(
        result.value.members,
        canViewMemberEmails,
        request.signal
      )
      return { kind: 'ok', value: { ...result.value, memberLabels } }
    }
  )
  route(
    'revokeProjectRoomAccess',
    OperationSchemas.revokeProjectRoomAccess.input,
    options.domain.revokeProjectRoomAccess
  )
  route(
    'listConversations',
    OperationSchemas.listConversations.input,
    options.domain.listConversations
  )
  route(
    'createConversation',
    OperationSchemas.createConversation.input,
    options.domain.createConversation
  )
  route('listMessages', OperationSchemas.listMessages.input, options.domain.listMessages)
  route('getMessage', OperationSchemas.getMessage.input, options.domain.getMessage)
  route(
    'getMessageImage',
    OperationSchemas.getMessageImage.input,
    options.domain.getMessageImage
  )
  route(
    'listConversationLocalDispatches',
    OperationSchemas.listConversationLocalDispatches.input,
    options.domain.listConversationLocalDispatches
  )
  route(
    'getLocalDispatch',
    OperationSchemas.getLocalDispatch.input,
    options.domain.getLocalDispatch
  )
  route(
    'confirmLocalDispatch',
    OperationSchemas.confirmLocalDispatch.input,
    options.domain.confirmLocalDispatch
  )
  route(
    'cancelLocalDispatch',
    OperationSchemas.cancelLocalDispatch.input,
    options.domain.cancelLocalDispatch
  )
  route(
    'retryLocalDispatch',
    OperationSchemas.retryLocalDispatch.input,
    options.domain.retryLocalDispatch
  )
  route(
    'shareLocalDispatchResult',
    OperationSchemas.shareLocalDispatchResult.input,
    options.domain.shareLocalDispatchResult
  )
  route(
    'proposeFollowUpModifyDispatch',
    OperationSchemas.proposeFollowUpModifyDispatch.input,
    options.domain.proposeFollowUpModifyDispatch
  )
  return app
}
