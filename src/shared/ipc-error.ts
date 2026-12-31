/** Main's own sentence, without the channel and error class Electron puts in front of it. */
export function readableRefusal(message: string): string {
  return message.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '')
}
