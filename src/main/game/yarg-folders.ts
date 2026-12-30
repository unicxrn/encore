import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

/**
 * The song folders YARG has been pointed at, read from YARG's own settings file.
 *
 * YARG has no default songs folder to probe the way Clone Hero has `~/.clonehero/Songs`: a
 * user adds folders in its settings, and it remembers them in one JSON file. Everything below
 * was read out of YARG's source at tag v0.15.0 and out of Unity's manual on 2026-12-30, and
 * each claim names the file it came from so the next reader can check it again.
 *
 * - **The file** is `settings.json` in YARG's persistent data directory.
 *   `Assets/Script/Settings/SettingsManager.cs`:
 *   `SettingsFile => Path.Combine(PathHelper.PersistentDataPath, "settings.json")`, written with
 *   Newtonsoft's `JsonConvert.SerializeObject` and `Formatting.Indented`.
 *
 * - **The directory** is Unity's `Application.persistentDataPath` plus one folder for the kind
 *   of build. `Assets/Script/Helpers/PathHelper.cs` appends `release` for a stable build,
 *   `nightly` for a nightly and `dev` for one run from the editor. So a stable and a nightly
 *   YARG on one machine keep two settings files, and both are read here. `dev` is a developer's
 *   own checkout and is left alone.
 *
 * - **Unity's half of the path** is `<root>/<company>/<product>`, and YARG's
 *   `ProjectSettings/ProjectSettings.asset` gives `companyName: YARC` and `productName: YARG`.
 *   Unity's manual puts the root at `$XDG_CONFIG_HOME/unity3d` on Linux, defaulting to
 *   `~/.config/unity3d`, and at `%userprofile%\AppData\LocalLow` on Windows.
 *
 * - **The key** is `SongFolders`, declared in `SettingsManager.Settings.cs` as
 *   `public List<string> SongFolders = new();` with no attribute renaming it, so it is written
 *   as a JSON array of strings under that exact name.
 *
 * What this does not reach, on purpose:
 *
 * - **macOS.** Unity's manual gives two possible roots there depending on which already exists,
 *   and there is no Mac to look at. No candidates rather than a guess.
 * - **A moved `XDG_CONFIG_HOME`.** Unity honours it; this reads `~/.config` only, as the score
 *   file locator does for Clone Hero's own Unity directory. Encore packaged as a snap is handed
 *   a rewritten value for that variable, so trusting it would look in the wrong place more often
 *   than it would find a moved one.
 * - **A YARG started with `--persistent-data-path`.** PathHelper lets a command line replace the
 *   directory outright, and nothing on disk says where it went.
 *
 * In all three the user adds the folder by hand, exactly as before this existed.
 *
 * READ ONLY, and one file only. YARG's score database and its song cache (`songcache.bin`) sit
 * in the same directory and are not opened, listed or named anywhere in this module: Encore has
 * no business with either in this release. yarg-folders.test.ts holds the imports of this file
 * to the two reading calls it makes.
 */

/** YARG's settings file, by the name SettingsManager.cs gives it. */
export const YARG_SETTINGS_FILE = 'settings.json'

/** The per-build folders PathHelper.cs appends, stable first. `dev` is deliberately absent. */
export const YARG_BUILD_DIRS = ['release', 'nightly'] as const

const UNITY_COMPANY = 'YARC'
const UNITY_PRODUCT = 'YARG'

/**
 * How much of a settings file is read before giving up on it.
 *
 * A real one is a few kilobytes. The cap is there because this path is read on the first-run
 * screen from a fixed location anything could have written to, and parsing a file of arbitrary
 * size there is a way to hang the welcome on somebody else's mistake.
 */
export const YARG_SETTINGS_MAX_BYTES = 1024 * 1024

/**
 * Every settings file worth reading for a platform, stable build first.
 *
 * An unrecognised platform, macOS included, yields none. See the module comment for why.
 */
export function yargSettingsCandidates(home: string, platform: NodeJS.Platform): string[] {
  const root = ((): string | null => {
    switch (platform) {
      case 'linux':
        return join(home, '.config', 'unity3d', UNITY_COMPANY, UNITY_PRODUCT)
      case 'win32':
        return join(home, 'AppData', 'LocalLow', UNITY_COMPANY, UNITY_PRODUCT)
      default:
        return null
    }
  })()
  if (root === null) return []
  return YARG_BUILD_DIRS.map((build) => join(root, build, YARG_SETTINGS_FILE))
}

/** A read that answers null instead of throwing, because "no YARG here" is the ordinary case. */
export type ReadTextFn = (path: string) => string | null

function readSmallText(path: string): string | null {
  try {
    if (statSync(path).size > YARG_SETTINGS_MAX_BYTES) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * The folders one settings file lists, or none.
 *
 * Every way this can go wrong ends in an empty list and not a throw. The file belongs to another
 * program, which may be half way through rewriting it, may be a version whose settings look
 * different, or may have been edited by hand. None of that is an error worth showing on a
 * welcome screen: the user is offered nothing from YARG and picks a folder themselves.
 *
 * Only absolute paths are kept. YARG stores what its own folder picker returned, which is
 * absolute; a relative entry would be resolved against Encore's working directory and name a
 * folder nobody chose.
 */
export function parseYargSongFolders(text: string): string[] {
  let parsed: unknown
  try {
    // A byte order mark is not JSON. Newtonsoft does not write one, and a file saved by a text
    // editor on Windows often has one.
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const folders = (parsed as { SongFolders?: unknown }).SongFolders
  if (!Array.isArray(folders)) return []
  return folders.filter(
    (folder): folder is string =>
      typeof folder === 'string' && folder.trim() !== '' && isAbsolute(folder)
  )
}

/**
 * Every song folder YARG knows about on this machine, in the order YARG lists them, stable
 * build first, each one once.
 *
 * Says nothing about whether a folder still exists: a library on an unplugged drive is still in
 * the list, and it is the caller, which already has an `exists` to ask, that leaves it out.
 *
 * `read` is injected for the reason `exists` is in detect-library.ts: the states worth testing
 * are a missing file, a torn one and one from a build that names things differently, and none
 * of them needs a YARG install.
 */
export function yargSongFolders(
  home: string,
  platform: NodeJS.Platform,
  read: ReadTextFn = readSmallText
): string[] {
  const seen = new Set<string>()
  const folders: string[] = []
  for (const file of yargSettingsCandidates(home, platform)) {
    const text = read(file)
    if (text === null) continue
    for (const folder of parseYargSongFolders(text)) {
      // Resolved, so `D:\Songs` and `D:\Songs\` are one folder and not two offers.
      const path = resolve(folder)
      if (seen.has(path)) continue
      seen.add(path)
      folders.push(path)
    }
  }
  return folders
}
