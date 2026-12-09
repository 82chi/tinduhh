import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import { StudySession, type StudySnapshot } from '../../app/utils/study'
import { applyStudyCommand, type ImportCounts, type StudyAck, type StudyRequest } from '../../app/utils/study-contract'

interface StateRow {
  revision: number
  checkpoint_revision: number
  audio_enabled: boolean
  catalog_revision?: number
}

interface Receipt {
  fingerprint: string
  revision: number
  outcome: ImportCounts | null
}

const checkpointInterval = 32
let checkpointCache: { revision: number, state: StudySnapshot | null } | undefined
const accountCheckpoints = new Map<string, { revision: number, catalog: number, state: StudySnapshot | null }>()

export const fingerprint = (input: string) => createHash('sha256').update(input).digest('hex')
export const selectiveStudyEnabled = () => process.env.TINDUH_SELECTIVE_STUDY !== 'false'

export interface StudyScope { userId: string }

function tables(scope?: StudyScope) {
  return scope ? {
    state: 'tinduh.user_study_state', progress: 'tinduh.user_word_progress', stamps: 'tinduh.user_prestige_stamps',
    receipts: 'tinduh.user_request_receipts', row: 'user_id = tinduh.actor_id()', account: 'user_id, ', actor: 'tinduh.actor_id(), ',
  } : {
    state: 'tinduh.study_state', progress: 'tinduh.word_progress', stamps: 'tinduh.prestige_stamps',
    receipts: 'tinduh.request_receipts', row: 'singleton', account: '', actor: '',
  }
}

export async function lockStudy(sql: PoolClient, write: boolean, scope?: StudyScope): Promise<StateRow> {
  const table = tables(scope)
  const result = await sql.query<StateRow>(
    `SELECT revision, checkpoint_revision, audio_enabled${scope ? ', catalog_revision' : ''} FROM ${table.state} WHERE ${table.row} ` +
    (write ? 'FOR UPDATE' : 'FOR SHARE'),
  )
  const row = result.rows[0]
  if (!row) throw createError({ statusCode: 503, statusMessage: 'Apply the database migrations first' })
  return row
}

export async function loadStudy(sql: PoolClient, row: StateRow, scope?: StudyScope): Promise<StudySession> {
  const table = tables(scope)
  const catalog = row.catalog_revision ?? 0
  const cached = scope ? accountCheckpoints.get(scope.userId) : checkpointCache
  let checkpoint = cached?.revision === row.checkpoint_revision &&
    (!scope || ('catalog' in cached && cached.catalog === catalog)) ? cached : undefined
  if (!checkpoint) {
    const queried = await sql.query<{ checkpoint: StudySnapshot | null }>(`SELECT checkpoint FROM ${table.state} WHERE ${table.row}`)
    checkpoint = { revision: row.checkpoint_revision, state: queried.rows[0]?.checkpoint ?? null }
    if (scope) {
      accountCheckpoints.delete(scope.userId)
      accountCheckpoints.set(scope.userId, { ...checkpoint, catalog })
      const oldest = accountCheckpoints.keys().next().value
      if (accountCheckpoints.size > 4 && oldest !== undefined) accountCheckpoints.delete(oldest)
    } else checkpointCache = checkpoint
  }
  let study: StudySession
  try {
    if (checkpoint.state === null && row.checkpoint_revision !== 0) {
      throw new Error('Written checkpoint is missing')
    }
    study = checkpoint.state === null ? new StudySession([], Date.now()) : StudySession.restore(checkpoint.state)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Study checkpoint format is incompatible' })
  }
  if (row.revision > row.checkpoint_revision) {
    const { rows } = await sql.query<{ command: StudyRequest }>(`
      SELECT command FROM ${table.receipts}
      WHERE ${scope ? `${table.row} AND ` : ''}revision > $1 AND revision <= $2 AND command IS NOT NULL ORDER BY revision
    `, [row.checkpoint_revision, row.revision])
    if (rows.length !== row.revision - row.checkpoint_revision) {
      throw createError({ statusCode: 503, statusMessage: 'Study checkpoint is incomplete' })
    }
    try {
      for (const { command } of rows) {
        if (!applyStudyCommand(study, command)) throw new Error('Saved command is incompatible')
      }
    } catch {
      throw createError({ statusCode: 503, statusMessage: 'Study checkpoint could not be restored' })
    }
  }
  return study
}

async function existingReceipt(sql: PoolClient, id: string, hash: string, scope?: StudyScope) {
  const table = tables(scope)
  const { rows } = await sql.query<Receipt>(
    `SELECT fingerprint, revision, outcome FROM ${table.receipts} WHERE ${scope ? `${table.row} AND ` : ''}id = $1`, [id],
  )
  const receipt = rows[0]
  if (receipt && receipt.fingerprint !== hash) {
    throw createError({ statusCode: 409, statusMessage: 'Request ID is already used for different data' })
  }
  return receipt
}

async function saveStudy(sql: PoolClient, row: StateRow, study: StudySession, options: {
  id: string
  hash: string
  at: number
  command?: StudyRequest
  outcome?: ImportCounts
  audioEnabled?: boolean
}, scope?: StudyScope) {
  const table = tables(scope)
  const revision = row.revision + 1
  const checkpoint = !options.command || options.command.command.type === 'start' ||
    revision - row.checkpoint_revision >= checkpointInterval
  await sql.query(`
    UPDATE ${table.state} SET revision = $1, audio_enabled = $2, updated_at = now(),
      checkpoint_revision = CASE WHEN $3 THEN $1 ELSE checkpoint_revision END,
      checkpoint = CASE WHEN $3 THEN $4::jsonb ELSE checkpoint END
    WHERE ${table.row}
  `, [revision, options.audioEnabled ?? row.audio_enabled, checkpoint, checkpoint ? JSON.stringify(study.snapshot()) : null])
  await sql.query(`
    INSERT INTO ${table.receipts} (${table.account}id, fingerprint, revision, happened_at, command, outcome)
    VALUES (${table.actor}$1, $2, $3, $4, $5::jsonb, $6::jsonb)
  `, [options.id, options.hash, revision, new Date(options.at),
    checkpoint ? null : JSON.stringify(options.command), options.outcome ? JSON.stringify(options.outcome) : null])
  return revision
}

async function writeProgress(sql: PoolClient, study: StudySession, ids: (string | undefined)[], scope?: StudyScope) {
  const table = tables(scope)
  const progress = [...new Set(ids)].flatMap((id) => {
    if (id === undefined) return []
    const current = study.progressFor(id)
    return [{
      word_id: id, status: current.status, last_answered_round: current.round,
      last_seen_at: current.lastSeenAt === null ? null : new Date(current.lastSeenAt).toISOString(),
    }]
  })
  if (!progress.length) return
  await sql.query(`
    INSERT INTO ${table.progress} (${table.account}word_id, prestige_number, status, last_seen_at, last_answered_round)
    SELECT ${table.actor}word_id, $2, status, last_seen_at, last_answered_round
      FROM jsonb_to_recordset($1::jsonb) AS item(word_id text, status text, last_seen_at timestamptz, last_answered_round integer)
    ON CONFLICT (${table.account}word_id) DO UPDATE SET prestige_number = excluded.prestige_number, status = excluded.status,
      last_seen_at = excluded.last_seen_at, last_answered_round = excluded.last_answered_round
  `, [JSON.stringify(progress), study.prestigeNumber])
}

export async function recordStudyRequest(sql: PoolClient, request: StudyRequest, scope?: StudyScope): Promise<StudyAck> {
  const table = tables(scope)
  const row = await lockStudy(sql, true, scope)
  const hash = fingerprint('study\0' + JSON.stringify(request))
  const receipt = await existingReceipt(sql, request.id, hash, scope)
  if (receipt) return { appliedRevision: receipt.revision, revision: row.revision }
  if (row.revision !== request.revision) throw createError({ statusCode: 409, statusMessage: 'Study changed on another session' })
  const study = await loadStudy(sql, row, scope)
  await applyCatalog(sql, row, study, scope)
  const current = study.currentId
  const stampCount = study.stamps.length
  const command = request.command
  if (request.catalogRevision !== undefined && row.catalog_revision !== request.catalogRevision) {
    throw createError({ statusCode: 409, statusMessage: 'Vocabulary changed before Prestige started' })
  }
  const rewindEncounter = command.type === 'rewind' ? study.rewindEncounterId : undefined
  if (!selectiveStudyEnabled() && ((command.type === 'mode' && command.category !== null) ||
    (command.type === 'vote' && study.category !== null))) {
    throw createError({ statusCode: 409, statusMessage: 'Selective study is disabled' })
  }
  const ids = command.type === 'start' ? await allVocabularyIds(sql) : undefined
  let applied: boolean
  try {
    applied = applyStudyCommand(study, request, ids)
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Study format could not be upgraded' })
  }
  if (!applied) throw createError({ statusCode: 409, statusMessage: 'Study card has changed' })
  if (command.type === 'vote' || command.type === 'rewind' || command.type === 'start' || command.type === 'mode') {
    await writeProgress(sql, study, [current, study.currentId, rewindEncounter], scope)
  }
  if (study.stamps.length < stampCount) {
    await sql.query(`DELETE FROM ${table.stamps} WHERE ${scope ? `${table.row} AND ` : ''}prestige_number = $1`, [stampCount])
  } else if (study.stamps.length > stampCount) {
    const stamp = study.stamps.at(-1)!
    await sql.query(`INSERT INTO ${table.stamps} VALUES (${table.actor}$1, $2, $3)`,
      [study.stamps.length, new Date(stamp.completedAt), stamp.wordCount])
  }
  const revision = await saveStudy(sql, row, study, {
    id: request.id, hash, at: request.at, command: request,
    audioEnabled: command.type === 'audio' ? command.enabled : undefined,
  }, scope)
  return { appliedRevision: revision, revision }
}

export async function recordImport(sql: PoolClient, id: string, raw: string, scope?: StudyScope): Promise<ImportCounts> {
  const row = await lockStudy(sql, true, scope)
  if (scope) await sql.query("SELECT pg_advisory_xact_lock(hashtext('tinduh-catalog'))")
  const hash = fingerprint('import\0' + raw)
  const receipt = await existingReceipt(sql, id, hash, scope)
  if (receipt?.outcome) return receipt.outcome
  const plan = await importPlan(sql, raw)
  const outcome = { added: 0, updated: 0, duplicates: plan.duplicates, errors: plan.errors }
  if (plan.errors.length || !plan.changes.length) return outcome
  const study = await loadStudy(sql, row, scope)
  await applyCatalog(sql, row, study, scope)
  const before = study.currentId
  const { newIds, updated } = await writeVocabulary(sql, plan.changes)
  outcome.added = newIds.length
  outcome.updated = updated
  outcome.duplicates += plan.added - newIds.length
  const at = Date.now()
  study.addNewIds(newIds, at)
  if (scope) {
    // The single Owner's state lock serializes every catalog writer.
    const catalogRevision = (row.catalog_revision ?? 0) + 1
    await sql.query('INSERT INTO tinduh.catalog_batches (revision, added_ids) VALUES ($1, $2)', [catalogRevision, newIds])
    await sql.query('UPDATE tinduh.user_study_state SET catalog_revision = $1 WHERE user_id = tinduh.actor_id()', [catalogRevision])
  }
  if (before !== study.currentId) await writeProgress(sql, study, [study.currentId], scope)
  await saveStudy(sql, row, study, { id, hash, at, outcome }, scope)
  return outcome
}

export async function catalogRevision(sql: PoolClient): Promise<number> {
  const { rows } = await sql.query<{ revision: number }>('SELECT coalesce(max(revision), 0) AS revision FROM tinduh.catalog_batches')
  return rows[0]?.revision ?? 0
}

export async function applyCatalog(sql: PoolClient, row: StateRow, study: StudySession, scope?: StudyScope) {
  if (!scope) return
  await lockCatalog(sql)
  const { rows } = await sql.query<{ revision: number, added_ids: string[], created_at: Date }>(
    'SELECT revision, added_ids, created_at FROM tinduh.catalog_batches WHERE revision > $1 ORDER BY revision', [row.catalog_revision],
  )
  const latest = rows.at(-1)
  if (!latest) return
  for (const batch of rows) study.addNewIds(batch.added_ids, batch.created_at.valueOf())
  await sql.query(`UPDATE tinduh.user_study_state SET catalog_revision = $1, checkpoint_revision = revision, checkpoint = $2::jsonb
    WHERE user_id = tinduh.actor_id()`, [latest.revision, JSON.stringify(study.snapshot())])
  row.catalog_revision = latest.revision
}

export async function lockCatalog(sql: PoolClient) {
  await sql.query("SELECT pg_advisory_xact_lock_shared(hashtext('tinduh-catalog'))")
}
