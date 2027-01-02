import { Zip, ZipPassThrough } from 'fflate'
import type { FileOffer } from '../peerProtocol'
import {
  FLUSH_GRACE_MS,
  startStreamDownload,
  streamReady,
  type StreamDownload
} from './streamClient'
import { triggerDownload } from './saveFile'

const EMPTY = new Uint8Array(0)

function stripControlChars(segment: string): string {
  return Array.from(segment)
    .filter((ch) => ch.charCodeAt(0) >= 0x20)
    .join('')
}

function safeEntryName(name: string): string {
  const cleaned = name
    .replace(/\\/g, '/')
    .split('/')
    .map(stripControlChars)
    .filter((segment) => segment && segment !== '.' && segment !== '..')
    .join('/')
  return cleaned || 'file'
}

export class ZipDownload {
  private queue: Promise<void> = Promise.resolve()
  private failure: unknown = null
  private zip!: Zip
  private readonly blobChunks: Uint8Array[] = []
  private readonly usedNames = new Set<string>()

  private constructor(
    private readonly zipName: string,
    private readonly stream: StreamDownload | null
  ) {}

  static async open(zipName: string): Promise<ZipDownload> {
    const stream = (await streamReady()) ? await startStreamDownload(zipName, Infinity) : null
    const self = new ZipDownload(zipName, stream)
    self.zip = new Zip((err, chunk, final) => {
      if (err) {
        self.failure ??= err
        return
      }
      if (stream) {
        self.queue = self.queue.then(() => stream.writer.write(chunk))
        if (final) self.queue = self.queue.then(() => stream.writer.close())
      } else {
        self.blobChunks.push(chunk)
      }
    })
    return self
  }

  private isTaken(path: string, isFile: boolean): boolean {
    // Windows and macOS treat names that differ only in case as the same file.
    const key = path.toLowerCase()
    return this.usedNames.has(key) || (isFile && this.usedNames.has(`${key}/`))
  }

  private unusedName(name: string): string {
    const segments = name.split('/')
    let path = ''
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1
      const dot = isFile ? segment.lastIndexOf('.') : -1
      const end = dot > 0 ? dot : segment.length
      let unused = path + segment
      for (let n = 1; this.isTaken(unused, isFile); n++) {
        unused = `${path}${segment.slice(0, end)} (${n})${segment.slice(end)}`
      }
      path = isFile ? unused : `${unused}/`
      this.usedNames.add(path.toLowerCase())
    })
    return path
  }

  async addFile({ name, path }: Pick<FileOffer, 'name' | 'path'>, file: File): Promise<void> {
    const folder = path.slice(0, path.lastIndexOf('/') + 1)
    const entry = new ZipPassThrough(this.unusedName(safeEntryName(folder + name)))
    this.zip.add(entry)
    const reader = file.stream().getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      entry.push(value, false)
      if (this.stream) await this.stream.writer.ready
      if (this.failure) throw this.failure
    }
    entry.push(EMPTY, true)
  }

  async finish(): Promise<void> {
    this.zip.end()
    await this.queue
    if (this.failure) throw this.failure
    if (this.stream) {
      setTimeout(this.stream.removeFrame, FLUSH_GRACE_MS)
    } else {
      triggerDownload(new Blob(this.blobChunks as BlobPart[]), this.zipName)
    }
  }

  async abort(err: unknown): Promise<void> {
    if (!this.stream) return
    await this.stream.writer
      .abort(err instanceof Error ? err : new Error(String(err)))
      .catch((error) => console.warn('Failed to abort zip stream', error))
    this.stream.removeFrame()
  }
}
