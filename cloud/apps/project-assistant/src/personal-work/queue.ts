import { roomOfPlanVersion } from '../project-domain/plan-roles.js'
import { expiredDispatchLease } from '../project-domain/local-dispatches.js'

const timestamp = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`
const utc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', ${timestamp})`

const plans = `
  plans AS (
    SELECT p.id AS project_id, p.name, plan.id AS plan_id, plan.title, plan.current_version,
      w.version, w.stage, w.submission, w.revision, t.conversation_id AS latest_room,
      COALESCE(roles.reviewer,p.owner_subject) AS reviewer,
      COALESCE(roles.executor,p.owner_subject) AS executor,
      COALESCE(roles.reviewer_generation,0) AS reviewer_generation,
      COALESCE(roles.executor_generation,0) AS executor_generation
    FROM projects p JOIN project_assistant.plans plan ON plan.project_id=p.id
    JOIN project_assistant.plan_versions v ON v.plan_id=plan.id AND v.version=plan.current_version
    ${roomOfPlanVersion}
    JOIN rooms ON rooms.conversation_id=t.conversation_id AND rooms.project_id=p.id
    LEFT JOIN project_assistant.plan_work w ON w.plan_id=plan.id
    LEFT JOIN project_assistant.plan_roles roles ON roles.plan_id=plan.id
  ),
  assigned AS (
    SELECT p.*, t.conversation_id, e.recorded_at, e.revision AS transition,
      CASE p.stage
        WHEN 'approved' THEN CASE WHEN p.version=p.current_version THEN 'create-task' ELSE 'check-version' END
        WHEN 'ready' THEN 'start'
        WHEN 'submitted' THEN 'inspect-submission'
        ELSE p.stage END AS kind
    FROM plans p
    JOIN project_assistant.plan_versions v ON v.plan_id=p.plan_id AND v.version=p.version
    ${roomOfPlanVersion}
    JOIN rooms ON rooms.conversation_id=t.conversation_id AND rooms.project_id=p.project_id
    JOIN LATERAL (
      SELECT revision, recorded_at FROM project_assistant.plan_work_events
      WHERE plan_id=p.plan_id AND version=p.version AND revision<=p.revision
        AND CASE p.stage
          WHEN 'submitted' THEN revision=p.submission AND action->>'kind'='submit'
          WHEN 'rework' THEN action->>'kind'='inspect' AND action->>'submission'=p.submission::text
          WHEN 'approved' THEN action->>'kind'='approve'
          WHEN 'ready' THEN action->>'kind' IN ('approve','create-task')
          WHEN 'in-progress' THEN action->>'kind'='start'
        END
      ORDER BY revision DESC LIMIT 1
    ) e ON true
    WHERE (p.stage IN ('submitted','rework') OR ($4 AND p.stage IN ('approved','ready','in-progress')))
      AND CASE p.stage WHEN 'submitted' THEN p.reviewer ELSE p.executor END=$1
      AND NOT (p.stage='approved' AND p.version<>p.current_version AND p.reviewer=$1
        AND EXISTS (SELECT 1 FROM project_assistant.plan_review_requests request
          WHERE request.plan_id=p.plan_id AND request.version=p.current_version AND request.state='pending'))
  )`

const taskItems = `
  SELECT w.project_id,w.name,w.kind,w.recorded_at,NULL::timestamptz AS expires_at,
    concat_ws(':',w.plan_id,w.version,w.stage,w.transition,
      CASE w.stage WHEN 'submitted' THEN w.reviewer_generation ELSE w.executor_generation END,
      CASE WHEN w.kind='check-version' THEN w.current_version::text
        WHEN run.risk IS NOT NULL THEN concat_ws(':',run.id,run.risk) END) AS occurrence,
    CASE WHEN w.stage='submitted' AND w.recorded_at<=statement_timestamp()-interval '24 hours' THEN 'long-wait'
         WHEN inspections.n=2 THEN 'returned-twice' ELSE run.risk END AS risk,
    jsonb_build_object('title',w.title,'currentVersion',w.current_version,
      'target',jsonb_build_object('planId',w.plan_id,'version',CASE WHEN w.kind='check-version' THEN w.current_version ELSE w.version END,
        'conversationId',CASE WHEN w.kind='check-version' THEN w.latest_room ELSE w.conversation_id END,
        'submission',CASE WHEN w.stage IN ('submitted','rework') THEN w.submission END),
      'lastVerifiedAt',CASE WHEN run.risk IS NOT NULL THEN ${utc('run.last_verified_at')} END,
      'repeatedChecks',CASE WHEN inspections.n=2 THEN inspections.repeated END) AS details
  FROM assigned w
  LEFT JOIN LATERAL (
    SELECT r.id,r.last_verified_at,
      CASE WHEN r.revoked_at IS NOT NULL THEN NULL
        WHEN r.phase='failed' AND r.verdict='exited' THEN 'execution-failed'
        WHEN r.phase IN ('claimed','running') AND r.last_observed IS NOT NULL AND
          CASE WHEN r.verdict='live' THEN r.last_observed+interval '30 seconds'
            WHEN r.verdict='unverifiable' THEN r.first_unverified_at END
            <=statement_timestamp()-interval '5 minutes' THEN 'unverified'
      END AS risk
    FROM project_assistant.execution_runs r
    WHERE w.stage='in-progress' AND r.project_id=w.project_id AND r.plan_id=w.plan_id AND r.attempt=w.transition
    ORDER BY r.created_at DESC,r.id DESC LIMIT 1
  ) run ON true
  LEFT JOIN LATERAL (
    WITH recent AS (
      SELECT action->'checks' AS checks FROM project_assistant.plan_work_events
      WHERE $4 AND w.stage='rework' AND plan_id=w.plan_id AND version=w.version
        AND action->>'kind'='inspect' AND revision<=w.transition
      ORDER BY revision DESC LIMIT 2
    )
    SELECT count(*) FILTER (WHERE checks @> '[{"passed":false}]') AS n,
      ARRAY(SELECT i FROM recent, jsonb_array_elements(checks) WITH ORDINALITY c(val,i)
        WHERE val->>'passed'='false' GROUP BY i HAVING count(*)=2 ORDER BY i) AS repeated
    FROM recent
  ) inspections ON true`

const reviews = `
  SELECT p.project_id,p.name,'review-plan',r.requested_at,NULL,
    concat_ws(':','review',r.id,r.version,p.reviewer_generation),NULL,
    jsonb_build_object('title',p.title,'currentVersion',p.current_version,
      'target',jsonb_build_object('planId',p.plan_id,'version',r.version,'conversationId',p.latest_room))
  FROM plans p JOIN project_assistant.plan_review_requests r
    ON r.plan_id=p.plan_id AND r.version=p.current_version AND r.state='pending'
  WHERE $4 AND p.reviewer=$1 AND p.stage IS DISTINCT FROM 'accepted'
    AND (p.version IS NULL OR p.version=p.current_version OR EXISTS (
      SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
      JOIN rooms ON rooms.conversation_id=t.conversation_id AND rooms.project_id=p.project_id
      WHERE v.plan_id=p.plan_id AND v.version=p.version))
    AND (p.version IS NULL OR p.version<p.current_version OR p.stage IN ('discussion','deferred','changes-requested'))`

const requests = `
  SELECT p.id,p.name,CASE WHEN r.request->>'kind'='question' THEN 'question' ELSE 'credential' END,
    r.created_at,r.expires_at,concat_ws(':','request',r.id,r.attempt_id),NULL,
    jsonb_build_object('target',jsonb_build_object('conversationId',t.conversation_id,
      'turnId',t.id,'attemptId',a.id,'requestId',r.id))
  FROM project_assistant.user_requests r
  JOIN project_assistant.turns t ON t.id=r.turn_id AND t.active AND t.requested_by=$1
  JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id AND a.id=r.attempt_id
    AND a.turn_id=t.id AND a.generation=r.generation AND a.worker_id=r.worker_id
  JOIN projects p ON p.id=t.project_id
  JOIN rooms ON rooms.project_id=p.id AND rooms.conversation_id=t.conversation_id
  WHERE $4 AND r.subject=$1 AND r.issuer=$3 AND r.state='pending' AND r.expires_at>statement_timestamp()
    AND a.state->>'kind' IN ('streaming','extracting') AND a.lease_expires_at>statement_timestamp()`

const dispatches = `
  SELECT p.id,p.name,CASE WHEN stale THEN 'recovery-pending' ELSE d.status END,
    CASE WHEN stale THEN a.lease_expires_at ELSE COALESCE(d.status_since,d.created_at) END,NULL,
    concat_ws(':','dispatch',d.id,d.proposal_hash,d.active_attempt_number,d.active_attempt_id,
      CASE WHEN stale OR d.status='recovery-pending' THEN NULL ELSE d.waiting_generation END,
      CASE WHEN stale THEN 'recovery-pending' ELSE d.status END),
    CASE WHEN stale OR d.status='recovery-pending' THEN 'recovering' END,
    jsonb_build_object('title',d.task_title,'target',jsonb_build_object('dispatchId',d.id,
      'conversationId',d.conversation_id))
  FROM project_assistant.local_agent_dispatches d
  JOIN projects p ON p.id=d.project_id
  JOIN rooms ON rooms.project_id=p.id AND rooms.conversation_id=d.conversation_id
  LEFT JOIN project_assistant.local_dispatch_attempts a ON a.id=d.active_attempt_id AND a.dispatch_id=d.id
    AND a.attempt_number=d.active_attempt_number AND a.revoked_at IS NULL
  CROSS JOIN LATERAL (SELECT ${expiredDispatchLease} AS stale) lease
  WHERE $4 AND d.requested_by=$1 AND d.revoked_at IS NULL AND (
    d.status='awaiting-confirmation' OR (d.status=a.status AND (
      (d.status IN ('awaiting-input','awaiting-approval') AND a.lease_expires_at>statement_timestamp())
      OR d.status='recovery-pending' OR stale)))`

export const visibleWork = `
  WITH projects AS (
    SELECT p.id,p.name,p.owner_subject FROM project_assistant.projects p
    JOIN project_assistant.project_members pm ON pm.project_id=p.id
    WHERE pm.subject=$1 AND pm.status='active' AND p.status='active'
  ), rooms AS (
    SELECT conversation_id,project_id FROM project_assistant.visible_room_members WHERE subject=$1
  ), ${plans},
  sources AS (
    ${taskItems}
    UNION ALL ${reviews}
    UNION ALL ${requests}
    UNION ALL ${dispatches}
  ), keyed AS (
    SELECT *, encode(sha256(convert_to($2::text||':'||occurrence,'UTF8')),'hex') COLLATE "C" AS item_key
    FROM sources
  ), visible AS (
    SELECT k.*,s.seen_at,s.snoozed_until,COALESCE(s.revision,0) AS state_revision,
      CASE WHEN s.snoozed_until>statement_timestamp() THEN 'later'
        WHEN kind='recovery-pending' OR (kind='in-progress' AND risk IS NOT NULL) THEN 'attention'
        WHEN kind='in-progress' THEN 'following' ELSE 'action' END AS bucket
    FROM keyed k LEFT JOIN project_assistant.personal_work_state s
      ON s.issuer=$3 AND s.subject=$1 AND s.item_key=k.item_key
    WHERE $4 OR s.snoozed_until IS NULL OR s.snoozed_until<=statement_timestamp()
  )`

export const item = `jsonb_strip_nulls(details || jsonb_build_object(
  'itemKey',item_key,'kind',kind,'group',bucket,'project',jsonb_build_object('id',project_id,'name',name),
  'enteredAt',${utc('recorded_at')},'expiresAt',${utc('expires_at')})
  || CASE WHEN $4 THEN jsonb_build_object('risk',risk,'seenAt',${utc('seen_at')},
    'snoozedUntil',CASE WHEN bucket='later' THEN ${utc('snoozed_until')} END,
    'stateRevision',state_revision) ELSE '{}'::jsonb END)`

export const listSql = `${visibleWork},
  filtered AS (
    SELECT * FROM visible WHERE ($5::uuid IS NULL OR project_id=$5)
  ), queue AS (
    SELECT *,row_number() OVER (ORDER BY
      CASE bucket WHEN 'action' THEN 1 WHEN 'attention' THEN 2 WHEN 'following' THEN 3 ELSE 4 END,
      CASE WHEN bucket='later' THEN snoozed_until END,
      CASE WHEN expires_at IS NOT NULL THEN 0 WHEN kind LIKE 'awaiting-%' THEN 1
           WHEN kind IN ('inspect-submission','review-plan') THEN 2 ELSE 3 END,
      expires_at,recorded_at,item_key) AS position
    FROM filtered WHERE ($6::text IS NULL OR bucket=$6)
      AND recorded_at<=COALESCE($7::timestamptz,statement_timestamp())
  ), page AS (
    SELECT * FROM queue WHERE position>COALESCE((SELECT position FROM queue WHERE item_key=$8),0)
      ORDER BY position LIMIT $9
  )
  SELECT ${utc('statement_timestamp()')} AS "serverTime",
    (SELECT count(*)::int FROM visible WHERE bucket='action') AS "badgeCount",
    EXISTS (SELECT 1 FROM visible WHERE bucket<>'later' AND risk IS NOT NULL) AS "hasRisk",
    count(*) FILTER (WHERE $6 IS NULL OR bucket=$6)::int AS total,
    jsonb_build_object('action',count(*) FILTER (WHERE bucket='action'),
      'attention',count(*) FILTER (WHERE bucket='attention'),
      'following',count(*) FILTER (WHERE bucket='following'),
      'later',count(*) FILTER (WHERE bucket='later')) AS counts,
    (SELECT encode(sha256(convert_to(COALESCE(string_agg(item_key||bucket,'' ORDER BY position),''),'UTF8')),'hex')
      FROM queue WHERE $8 IS NOT NULL OR ($9>0 AND (SELECT count(*) FROM page)=$9)) AS "queueFingerprint",
    ($8 IS NULL OR EXISTS (SELECT 1 FROM queue WHERE item_key=$8)) AS valid,
    (SELECT COALESCE(jsonb_agg(${item} ORDER BY position),'[]') FROM page) AS items
  FROM filtered`
