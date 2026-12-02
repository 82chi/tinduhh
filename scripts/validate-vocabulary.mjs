import { readFile } from 'node:fs/promises'
import Ajv2020 from 'ajv/dist/2020.js'

const [file] = process.argv.slice(2)
if (!file || process.argv.length !== 3) {
  console.error('Usage: npm run vocab:validate -- <file.jsonl>')
  process.exitCode = 2
} else {
  await validateFile(file)
}

async function validateFile(file) {
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file))
  } catch {
    console.error('Cannot read the file as UTF-8.')
    process.exitCode = 2
    return
  }

  const schema = JSON.parse(await readFile(new URL('../schemas/tinduh-vocabulary.schema.json', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  const valid = ajv.compile(schema)
  let records = 0
  let invalid = 0
  const lines = text.split(/\r\n|[\n\r]/u)

  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    records++
    let row
    try {
      row = JSON.parse(line)
    } catch {
      console.error(`Line ${index + 1}: Invalid JSON.`)
      invalid++
      continue
    }
    if (!valid(row)) {
      console.error(`Line ${index + 1}: ${ajv.errorsText(valid.errors, { dataVar: 'record' })}`)
      invalid++
    }
  }

  if (!records) console.error('No JSONL records found.')
  else console.log(`${records - invalid} of ${records} records match the Tinduh vocabulary schema.`)
  if (!records || invalid) process.exitCode = 1
}
