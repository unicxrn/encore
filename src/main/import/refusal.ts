/**
 * Why an import turned something away, as a value the caller can act on.
 *
 * A class of its own and not a bare Error for two reasons. The importer has to tell a designed
 * refusal ("this archive points outside itself") from a fault ("EIO"), because the first is the
 * answer the user gets and the second is reported as a failure with whatever the system said.
 * And every test of a hostile input asserts on `code`, which is what lets a mutation test show
 * WHICH guard caught it: an archive that slips past the name check and is caught by the
 * containment check behind it still refuses, with a different code.
 */
export type RefusalCode =
  // Whole-source refusals.
  | 'not-a-path'
  | 'not-found'
  | 'unsupported'
  | 'in-library'
  | 'no-library'
  | 'no-chart'
  | 'too-much-to-search'
  // Archives.
  | 'not-a-zip'
  | 'not-an-archive'
  | 'damaged'
  | 'unsafe-name'
  | 'escapes'
  | 'link-entry'
  | 'name-collision'
  | 'encrypted'
  | 'unsupported-compression'
  | 'too-many-entries'
  // Either.
  | 'too-large'
  | 'no-space'
  // Per chart.
  | 'no-notes'
  | 'unreadable'
  | 'has-link'
  | 'changed-while-copying'
  | 'no-free-name'

export class ImportRefused extends Error {
  constructor(
    public readonly code: RefusalCode,
    message: string
  ) {
    super(message)
    this.name = 'ImportRefused'
  }
}

/**
 * What an import rejects with when the user stopped it.
 *
 * Not an `ImportRefused`: nothing was wrong with what was being imported. `AbortSignal` aborts
 * with a DOMException of its own, which the stream pipeline surfaces as an `AbortError`; this
 * is the same thing said by the code that checks the signal between steps.
 */
export class ImportCanceled extends Error {
  constructor() {
    super('Import canceled')
    this.name = 'ImportCanceled'
  }
}

/** Whether `err` is a cancel, from either of the two places one can come from. */
export function isCancel(err: unknown): boolean {
  return (
    err instanceof ImportCanceled ||
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'ImportCanceled'))
  )
}

/** Throws `ImportCanceled` if `signal` has fired. Called between steps that cannot be aborted. */
export function throwIfCanceled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ImportCanceled()
}
