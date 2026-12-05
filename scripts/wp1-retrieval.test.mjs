import assert from 'node:assert/strict'
import { classifyKind, classifyFailure, FAILURE_KIND } from '../src/lib/retrieval.js'

const cases = [
  [{ status: 401 }, FAILURE_KIND.AUTH, '401 is authentication'],
  [{ status: 403 }, FAILURE_KIND.FORBIDDEN, '403 is authorization'],
  [{ message: 'JWT expired' }, FAILURE_KIND.AUTH, 'expired JWT is authentication'],
  [{ message: 'permission denied' }, FAILURE_KIND.FORBIDDEN, 'permission denial is authorization'],
  [{ message: 'row-level security policy violation' }, FAILURE_KIND.FORBIDDEN, 'RLS denial is authorization'],
  [{ code: 'PGRST116', message: 'The result contains 0 rows' }, FAILURE_KIND.NOT_FOUND, 'explicit zero rows means not found'],
  [{ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, FAILURE_KIND.UNKNOWN, 'ambiguous cardinality is not not-found'],
  [{ code: 'PGRST116', message: 'The result contains 2 rows' }, FAILURE_KIND.UNKNOWN, 'multiple rows are not not-found'],
  [{ message: 'Failed to fetch' }, FAILURE_KIND.NETWORK, 'network errors are classified'],
  [{ status: 503 }, FAILURE_KIND.SERVER, 'server errors are classified'],
]

for (const [error, expected, description] of cases) {
  assert.equal(classifyKind(error), expected, description)
}

assert.equal(
  classifyFailure({ status: 403 }).message.includes('permission'),
  true,
  'authorization message must not claim the session expired'
)

assert.equal(
  classifyFailure({ status: 401 }).kind,
  FAILURE_KIND.AUTH,
  'authentication failure retains AUTH kind'
)

console.log(`B0 classifier tests passed: ${cases.length + 2}`)