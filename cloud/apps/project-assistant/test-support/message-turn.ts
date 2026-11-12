import { randomUUID } from 'node:crypto'
import { appendUserMessage } from '../src/project-domain/messages.js'
import { requireConversation } from '../src/project-domain/project-access.js'

export async function appendFixtureUserMessage(input: Parameters<typeof appendUserMessage>[0]) {
  const { project } = await requireConversation({ ...input, write: true })
  const attemptId = randomUUID()
  const inserted = await input.client.query(
    `INSERT INTO project_assistant.turns(id,project_id,conversation_id,requested_by,request_id,input_fingerprint,mode,current_attempt_id,active)
     VALUES($1,$2,$3,$4,$5,$6,'{"kind":"chat"}',$7,false) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [
      input.turnId,
      project.id,
      input.conversationId,
      input.identity.subject,
      randomUUID(),
      'a'.repeat(64),
      attemptId
    ]
  )
  if (inserted.rowCount === 1)
    await input.client.query(
      `INSERT INTO project_assistant.generation_attempts(id,turn_id,number,state)
     VALUES($1,$2,1,'{"kind":"interrupted","checkpoint":0,"reason":"service-restarted"}')`,
      [attemptId, input.turnId]
    )
  const message = await appendUserMessage(input)
  if (inserted.rowCount === 1)
    await input.client.query('UPDATE project_assistant.turns SET message_id=$2 WHERE id=$1', [
      input.turnId,
      message.id
    ])
  return message
}
