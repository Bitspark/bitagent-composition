# bitagent-composition

`bitagent-composition` is the family-neutral seam for product locks, composition results, and evidence checks. It has no knowledge of stores, kernels, runners, stations, or their operation names.

## Ownership

The product or runs repository supplies a lock through `createLock`. The selected implementation, harness, and other artifacts are represented as named picks. `withLockDigest` derives the one digest that identifies the complete selection.

A harness or implementation supplies result records through `createResult`. The composition runner invokes `verifyResults` to ensure every record belongs to the exact lock, has a declared case and outcome, and carries its evidence class.

The `bitagent-composition` package consumes only these generic records. It does not open providers, fetch repositories, or run domain cases.

## Lock contract

```ts
export interface Pick {
  repository: string
  commit: string
  version?: string
  artifact?: string
  [key: string]: unknown
}

export interface CompositionLock {
  schema: 'bitagent-composition/lock'
  version: 1
  product: string
  picks: Record<string, Pick>
  inputs?: Record<string, unknown>
  metadata?: Record<string, unknown>
  digest?: string
}
```

A lock is valid only when each pick contains a repository and a full Git commit. The digest covers the canonical lock without its `digest` field, so changing any nested pick or input changes the digest.

## Result contract

```ts
export type Outcome = 'passed' | 'failed' | 'not-run' | 'broken'
export type EvidenceClass = 'contract' | 'implementation' | 'performance' | 'comparison' | 'verification'

export interface CompositionResult {
  schema: 'bitagent-composition/result'
  version: 1
  lockDigest: string
  case: string
  variant?: string
  outcome: Outcome
  evidence: EvidenceClass
  details?: Record<string, unknown>
  measured?: Record<string, number>
}
```

A result records evidence for one case and belongs to exactly one lock digest. The package does not decide whether a domain-specific failed case is acceptable. Consumers classify expected failures in their own domain-owned data.

## Verification

```js
const lock = withLockDigest(createLock({ product: 'store-one', picks }))
const result = createResult({ lockDigest: lock.digest, case: 'list', outcome: 'passed', evidence: 'contract' })
const check = verifyResults(lock, [result], { expectedCases: ['list'] })
```

`verifyResults` returns `{ ok, errors, results }`. It reports missing expected cases, duplicate case and variant keys, malformed records, and lock-digest mismatches. It does not contact GitHub or an artifact store. The repository-level verification reader can add those sources around this pure validation seam.

The command line reader validates a lock and a JSON array of results:

```text
npx bitagent-composition-verify lock.json results.json
```

## Repository boundary

The Store One runs repository should keep composition data and pages. It should use this package for lock and result validation instead of maintaining a second `pins.json` schema. Store-specific providers and harnesses remain outside this package.

The runtime handoff is available through `runWithProvider`. It accepts a
`RuntimeProvider`, gives one opened `RuntimeInstance` to the supplied case
function, and closes that instance in a `finally` path. It owns lifecycle
guarantees while the callback owns domain cases and judgments.
