declare module 'libarchive.js/src/webworker/wasm-gen/libarchive.js' {
  /** The part of the compiled module the worker calls. Pointers are plain numbers. */
  export interface LibArchive {
    HEAPU8: Uint8Array
    cwrap(name: string, returns: 'number' | 'string' | null, takes: string[]): CallableFunction
    _malloc(size: number): number
    _free(pointer: number): void
    _get_next_entry(archive: number): number
    _get_filedata(archive: number, size: number): number
    _archive_entry_filetype(entry: number): number
    _archive_entry_size(entry: number): number
    _archive_entry_is_encrypted(entry: number): number
    _archive_entry_pathname(entry: number): number
    _archive_entry_pathname_utf8(entry: number): number
    _archive_error_string(archive: number): number
  }
  export default function load(options: {
    wasmBinary: Uint8Array
    print: (text: string) => void
    printErr: (text: string) => void
  }): Promise<LibArchive>
}
