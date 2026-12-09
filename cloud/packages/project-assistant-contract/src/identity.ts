import { z } from 'zod'

export const SubjectSchema = z.string().uuid().brand<'AssistantSubject'>()
export const ProjectIdSchema = z.string().uuid().brand<'ProjectId'>()
export const ConversationIdSchema = z.string().uuid().brand<'ConversationId'>()
export const MessageIdSchema = z.string().uuid().brand<'MessageId'>()
export const ImageIdSchema = z.string().uuid().brand<'MessageImageId'>()
export const TurnIdSchema = z.string().uuid().brand<'TurnId'>()
export const AttemptIdSchema = z.string().uuid().brand<'AttemptId'>()
export const EntryIdSchema = z.string().uuid().brand<'ContextEntryId'>()
export const ProposalIdSchema = z.string().uuid().brand<'ContextProposalId'>()
export const PlanIdSchema = z.string().uuid().brand<'PlanId'>()
export const SnapshotIdSchema = z.string().uuid().brand<'SnapshotId'>()
export const InvitationIdSchema = z.string().uuid().brand<'InvitationId'>()
export const AssistantIdSchema = z.string().min(1).max(128).brand<'AssistantId'>()
export const RequestIdSchema = z.string().uuid().brand<'IdempotencyKey'>()
export const SequenceSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
export const VersionSchema = SequenceSchema
export const TimestampSchema = z.string().datetime({ offset: true })
export const FingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/)
export const MemberEmailSchema = z.string().trim().email().max(254)
export const ProjectMemberRoleSchema = z.enum(['owner', 'maintainer', 'member'])
export const ProjectInvitationRoleSchema = z.enum(['maintainer', 'member'])

// Construct only after P01 verifies the configured issuer, audience, signature and expiry.
export const IdentitySchema = z
  .object({
    kind: z.literal('project-assistant-user'),
    issuer: z.string().url(),
    subject: SubjectSchema
  })
  .strict()

export const AuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), subject: SubjectSchema }).strict(),
  z.object({ kind: z.literal('assistant'), assistantId: AssistantIdSchema }).strict()
])
export const MemberSchema = z
  .object({
    projectId: ProjectIdSchema,
    subject: SubjectSchema,
    role: ProjectMemberRoleSchema,
    status: z.enum(['active', 'revoked'])
  })
  .strict()
export const ParticipantSchema = z
  .object({
    conversationId: ConversationIdSchema,
    author: AuthorSchema
  })
  .strict()

export type Identity = z.infer<typeof IdentitySchema>
export type Subject = z.infer<typeof SubjectSchema>
export type ProjectId = z.infer<typeof ProjectIdSchema>
export type ConversationId = z.infer<typeof ConversationIdSchema>
export type MessageId = z.infer<typeof MessageIdSchema>
export type ImageId = z.infer<typeof ImageIdSchema>
export type TurnId = z.infer<typeof TurnIdSchema>
export type AttemptId = z.infer<typeof AttemptIdSchema>
export type SnapshotId = z.infer<typeof SnapshotIdSchema>
export type InvitationId = z.infer<typeof InvitationIdSchema>
export type ProjectMemberRole = z.infer<typeof ProjectMemberRoleSchema>
export type ProjectInvitationRole = z.infer<typeof ProjectInvitationRoleSchema>
export type RequestId = z.infer<typeof RequestIdSchema>
export type Author = z.infer<typeof AuthorSchema>
export type ContextEntryId = z.infer<typeof EntryIdSchema>
export type ContextProposalId = z.infer<typeof ProposalIdSchema>
export type PlanId = z.infer<typeof PlanIdSchema>
export type AssistantId = z.infer<typeof AssistantIdSchema>
export type Member = z.infer<typeof MemberSchema>
export type Participant = z.infer<typeof ParticipantSchema>
