import { ImportRefused } from './refusal'

/**
 * Turns an archive entry's name into path segments that are safe to join under a directory, or
 * refuses the name.
 *
 * An entry name is a string an attacker chose. Joined to a destination as it stands it can
 * write anywhere the process can: `../../.bashrc`, `/etc/cron.d/x`, `C:\Users\x\Startup\a.bat`,
 * `\\server\share\x`. This is the first of two guards against that; `extractZip` checks the
 * joined path for containment again behind it, so that a mistake here still cannot write
 * outside the destination.
 *
 * The rules, and why each is a refusal and not a repair:
 *
 * - A NUL or any other control character. No chart file is named with one, and a name that
 *   differs from another only by an invisible character is how one file is passed off as
 *   another.
 * - An absolute path, in any spelling: a leading `/` or `\`, which also covers UNC paths, and a
 *   drive letter.
 * - A `..` segment anywhere. Even one that would stay inside the destination once resolved
 *   (`a/../b`) is refused: no archiver writes one, so its only use is to probe an extractor.
 *
 * Backslashes are separators here on every platform. The zip format says entries use `/`, but
 * archives made on Windows by careless tools carry `\`, and an extractor that treats `\` as a
 * name character on Linux and as a separator on Windows is one whose safety depends on where it
 * runs. Stripping the directory part instead (which the `.sng` path does, since a `.sng` is flat
 * by definition) is not available here: a song pack's folders are what separates its charts.
 *
 * On Windows four more things are refused, because each one makes the filesystem write to a
 * file other than the one named: a `:` (an alternate data stream of some other file), a
 * trailing dot or space (silently dropped, so `song.ini.` IS `song.ini`), a reserved device name
 * (`nul`, `con`, `com1`), and the characters the filesystem rejects anyway. `platform` is a
 * parameter so those rules are tested on the machine that does not have them.
 *
 * Returns no segments for a name that says nothing, such as `./` or the empty string. The
 * caller skips those.
 */
export function safeEntrySegments(
  rawName: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\x00-\x1f\x7f]/.test(rawName)) {
    throw new ImportRefused(
      'unsafe-name',
      `an entry's name contains a control character (${JSON.stringify(rawName)})`
    )
  }
  const name = rawName.replaceAll('\\', '/')
  if (name.startsWith('/')) {
    throw new ImportRefused('unsafe-name', `an entry has an absolute path ("${rawName}")`)
  }
  if (/^[A-Za-z]:/.test(name)) {
    throw new ImportRefused('unsafe-name', `an entry names a drive ("${rawName}")`)
  }
  const segments: string[] = []
  for (const segment of name.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      throw new ImportRefused('unsafe-name', `an entry points outside the archive ("${rawName}")`)
    }
    if (platform === 'win32') assertWindowsSegment(segment, rawName)
    segments.push(segment)
  }
  return segments
}

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i

function assertWindowsSegment(segment: string, rawName: string): void {
  if (/[<>:"|?*]/.test(segment) || /[. ]$/.test(segment) || WINDOWS_DEVICE.test(segment)) {
    throw new ImportRefused(
      'unsafe-name',
      `an entry has a name Windows would write somewhere else ("${rawName}")`
    )
  }
}

/**
 * One spelling for every name a case-insensitive or normalisation-insensitive filesystem would
 * treat as the same file.
 *
 * NFC then lower case. That is not exactly what any one filesystem does (NTFS folds case by its
 * own table and does not normalise, APFS does both, ext4 does neither), and it does not need to
 * be: this is only ever used to REFUSE, so being a little wider than a given filesystem costs an
 * archive that was already playing games with its names, and being narrower is what the
 * exclusive-create flag in the writer is for.
 */
export function collisionKey(segments: readonly string[]): string {
  return segments.join('/').normalize('NFC').toLowerCase()
}

/**
 * Refuses a set of entries in which two would land on one path.
 *
 * Three ways that happens, all refused:
 *
 * - The same name twice. A zip may legally hold one, and which copy survives depends on the
 *   extractor, which is how a file a scanner approved is swapped for one it never saw.
 * - Two names that differ only by case or by Unicode form. Distinct on the filesystem this was
 *   tested on, one file on the next.
 * - A file where another entry needs a directory (`a` and `a/b`).
 *
 * Directories are compared by spelling as well as by key, so `Song/notes.chart` beside
 * `song/song.ini` is refused too: two folders here, one chart there.
 */
export function assertNoCollisions(
  entries: readonly { segments: readonly string[]; directory: boolean; name: string }[]
): void {
  const files = new Map<string, string>()
  const directories = new Map<string, string>()

  const claimDirectory = (segments: readonly string[], name: string): void => {
    const key = collisionKey(segments)
    const spelling = segments.join('/')
    const held = directories.get(key)
    if (held !== undefined && held !== spelling) {
      throw new ImportRefused(
        'name-collision',
        `two of its folders differ only by capital letters or accents ("${held}" and "${spelling}")`
      )
    }
    if (files.has(key)) {
      throw new ImportRefused(
        'name-collision',
        `"${name}" needs a folder where "${files.get(key)}" is a file`
      )
    }
    directories.set(key, spelling)
  }

  for (const entry of entries) {
    if (entry.segments.length === 0) continue
    const parents = entry.directory ? entry.segments.length : entry.segments.length - 1
    for (let depth = 1; depth <= parents; depth++) {
      claimDirectory(entry.segments.slice(0, depth), entry.name)
    }
    if (entry.directory) continue
    const key = collisionKey(entry.segments)
    const held = files.get(key)
    if (held !== undefined) {
      throw new ImportRefused(
        'name-collision',
        held === entry.name
          ? `it holds "${entry.name}" twice`
          : `two of its files differ only by capital letters or accents ("${held}" and "${entry.name}")`
      )
    }
    if (directories.has(key)) {
      throw new ImportRefused(
        'name-collision',
        `"${entry.name}" is a file where another entry needs a folder`
      )
    }
    files.set(key, entry.name)
  }
}
