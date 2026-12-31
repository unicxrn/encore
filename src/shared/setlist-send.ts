/**
 * Putting a setlist in a game, as it crosses the IPC boundary.
 *
 * Both games keep a setlist as a file of chart checksums, so sending one writes a small file into
 * the game's own folder. No chart is moved, copied or changed.
 */

export type SetlistGame = 'cloneHero' | 'yarg'

export const GAME_NAMES: Record<SetlistGame, string> = { cloneHero: 'Clone Hero', yarg: 'YARG' }

/** Which games have a folder on this computer that a setlist can be written to. */
export interface SetlistGames {
  cloneHero: boolean
  yarg: boolean
}

export interface SetlistSent {
  game: SetlistGame
  /** The name the setlist has in the game. Differs from Encore's when that name was taken. */
  name: string
  /** How many songs went in. */
  songs: number
  /** Entries left out: not in the library, or a chart whose notes could not be read. */
  left: number
}

/** What to tell the user once a setlist is in a game, in the words the game's own menu uses. */
export function sentLine(sent: SetlistSent): string {
  const songs = `${sent.songs.toLocaleString('en')} ${sent.songs === 1 ? 'song' : 'songs'}`
  const left =
    sent.left === 0
      ? ''
      : ` ${sent.left.toLocaleString('en')} left out, because ${sent.left === 1 ? 'it is' : 'they are'} not in your library.`
  const where =
    sent.game === 'cloneHero'
      ? 'In the song list, open Song Options, then Setlist Options, then Load Setlist.'
      : 'Find it under playlists in the music library. If YARG is open, restart it first.'
  return `"${sent.name}" is in ${GAME_NAMES[sent.game]} with ${songs}.${left} ${where}`
}
