/**
 * Fixed sentences for the archive. The constructor accepts only these, so
 * a path, a passphrase, or a value from the export cannot be put on the
 * error that the command prints.
 */
export const archiveMessages = {
  passphraseRequired: 'A passphrase is required.',
  gnupgRequired: 'GnuPG is required.',
  couldNotClose: 'The archive could not be closed.',
  couldNotRead: 'The archive could not be read.',
  recordInvalid: 'The permanent record is not valid.',
  fileInvalid: 'The file path is not valid.',
  archiveMissing: 'The archive is not there.',
  recordDirectoryInvalid: 'The record directory is not valid.',
} as const

export type ArchiveMessage = (typeof archiveMessages)[keyof typeof archiveMessages]

export class LegacyImportArchiveError extends Error {
  constructor(message: ArchiveMessage) {
    super(message)
    this.name = 'LegacyImportArchiveError'
  }
}
