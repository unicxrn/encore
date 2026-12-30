import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { extractSngEntries, readSngFile } from '../downloads/sng'
import { ImportRefused } from './refusal'

/**
 * Unpacks a `.sng` into `dest`, which must not exist, the way a download in folder format is.
 *
 * The same reader with the same options as the download's finalize step, so an imported `.sng`
 * and the same chart downloaded as a folder come out as the same files: the archive's own
 * entries, plus the `song.ini` parse-sng writes from the header, which is where a `.sng` keeps
 * its title and its difficulties.
 *
 * Entry names are flattened to their last segment and refused when that leaves nothing, exactly
 * as the download does it, and each file is created exclusively so two entries cannot share a
 * name. The caller checks the result against the archive's two identities and discards it if
 * either moved; nothing here is trusted to have got it right.
 */
export async function unpackSng(sngPath: string, dest: string): Promise<void> {
  const entries = await readSngFile(sngPath, extractSngEntries)
  await mkdir(dest)
  for (const entry of entries) {
    const safeName = basename(entry.fileName.replaceAll('\\', '/'))
    if (!safeName || safeName === '.' || safeName === '..') {
      throw new ImportRefused('unsafe-name', `it holds an entry with no usable name`)
    }
    await writeFile(join(dest, safeName), entry.data, { flag: 'wx' })
  }
}
