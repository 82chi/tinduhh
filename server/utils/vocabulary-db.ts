import type { Pool, PoolClient } from 'pg'
import { importLookupKeys, previewJsonl } from '../../app/utils/jsonl'
import { MemoryVocabulary, type VocabularyChange, type VocabularyWord } from '../../app/utils/vocabulary'

const batchSize = 200

export async function vocabularyRows(sql: Pool | PoolClient, ids: readonly string[], words: readonly string[] = []) {
  if (!ids.length && !words.length) return []
  const result = await sql.query<VocabularyWord>(`
    SELECT w.id, w.word, w.normalized_word AS "normalizedWord", w.ipa, w.cefr, w.sources,
      COALESCE(s.senses, '[]'::jsonb) AS senses
    FROM tinduh.words w
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'senseKey', sense_key, 'pos', pos, 'synonyms', synonyms, 'definition', definition,
        'meaning', meaning, 'example', example, 'translation', translation,
        'exampleSource', example_source, 'exampleType', example_type
      ) ORDER BY position) AS senses
      FROM tinduh.word_senses WHERE word_id = w.id
    ) s ON true
    WHERE w.id = ANY($1::text[]) OR w.normalized_word = ANY($2::text[])
  `, [ids, words])
  return result.rows
}

export async function allVocabularyIds(sql: PoolClient) {
  const { rows } = await sql.query<{ id: string }>('SELECT id FROM tinduh.words ORDER BY id')
  return rows.map(row => row.id)
}

export async function importPlan(sql: Pool | PoolClient, raw: string) {
  const keys = importLookupKeys(raw)
  return previewJsonl(raw, new MemoryVocabulary(await vocabularyRows(sql, keys.ids, keys.words)))
}

export async function writeVocabulary(sql: PoolClient, changes: VocabularyChange[]) {
  const newIds: string[] = []
  let updated = 0
  for (let index = 0; index < changes.length; index += batchSize) {
    const batch = changes.slice(index, index + batchSize)
    const payload = JSON.stringify(batch.map(({ operation, word }) => ({
      operation, id: word.id, word: word.word, normalized_word: word.normalizedWord,
      ipa: word.ipa, cefr: word.cefr, sources: word.sources,
    })))
    const wrote = await sql.query<{ id: string, is_new: boolean }>(`
      WITH data AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
          operation text, id text, word text, normalized_word text, ipa text, cefr text, sources text[]
        )
      ), inserted AS (
        INSERT INTO tinduh.words (id, word, normalized_word, ipa, cefr, sources)
        SELECT id, word, normalized_word, ipa, cefr, sources FROM data WHERE operation = 'ADD'
        ON CONFLICT DO NOTHING RETURNING id
      ), updated AS (
        UPDATE tinduh.words w SET word = d.word, ipa = d.ipa, cefr = d.cefr, sources = d.sources, updated_at = now()
        FROM data d WHERE d.operation = 'UPDATE' AND w.id = d.id AND w.normalized_word = d.normalized_word
        RETURNING w.id
      )
      SELECT id, true AS is_new FROM inserted
      UNION ALL SELECT id, false AS is_new FROM updated
    `, [payload])
    const writtenIds = new Set<string>()
    for (const row of wrote.rows) {
      writtenIds.add(row.id)
      if (row.is_new) newIds.push(row.id)
      else updated++
    }
    const senses = batch.filter(change => writtenIds.has(change.word.id)).flatMap(({ word }) =>
      word.senses.map((sense, position) => ({
        word_id: word.id, sense_key: sense.senseKey, position, pos: sense.pos,
        synonyms: sense.synonyms, definition: sense.definition, meaning: sense.meaning,
        example: sense.example, translation: sense.translation,
        example_source: sense.exampleSource, example_type: sense.exampleType,
      })))
    if (!senses.length) continue
    await sql.query(`
      INSERT INTO tinduh.word_senses (word_id, sense_key, position, pos, synonyms, definition, meaning,
        example, translation, example_source, example_type)
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(word_id text, sense_key text, position integer,
        pos text, synonyms text[], definition text, meaning text, example text, translation text,
        example_source text, example_type text)
      ON CONFLICT (word_id, sense_key) DO UPDATE SET position = excluded.position, pos = excluded.pos,
        synonyms = excluded.synonyms, definition = excluded.definition, meaning = excluded.meaning,
        example = excluded.example, translation = excluded.translation,
        example_source = excluded.example_source, example_type = excluded.example_type
    `, [JSON.stringify(senses)])
  }
  return { newIds, updated }
}
