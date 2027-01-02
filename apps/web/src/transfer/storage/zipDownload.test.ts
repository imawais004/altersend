import { expect, it, vi } from 'vitest'
import { unzipSync } from 'fflate'
import { triggerDownload } from './saveFile'
import { ZipDownload } from './zipDownload'

vi.mock('./streamClient', () => ({ streamReady: async () => false }))
vi.mock('./saveFile', () => ({ triggerDownload: vi.fn() }))

it('keeps every file when names repeat across folders or clash', async () => {
  const zip = await ZipDownload.open('files.zip')
  const paths = [
    '/trip/a/IMG_1.jpg',
    '/trip/b/IMG_1.jpg',
    '/notes.txt',
    '/Notes.txt',
    '/notes.txt',
    '/v1.2/LICENSE',
    '/v1.2/LICENSE',
    '/photos',
    '/Photos/a.jpg',
    '/photos/b.jpg',
    '/music/c.mp3',
    '/music'
  ]
  for (const [index, path] of paths.entries()) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    await zip.addFile({ name, path }, new File([String(index)], name))
  }
  await zip.addFile({ name: 'Shown name.pdf', path: '/docs/cached-123' }, new File(['12'], ''))
  await zip.finish()

  const blob = vi.mocked(triggerDownload).mock.calls[0][0] as Blob
  const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  const contents = Object.entries(entries).map(([name, data]) => [
    name,
    new TextDecoder().decode(data)
  ])
  expect(Object.fromEntries(contents)).toEqual({
    'trip/a/IMG_1.jpg': '0',
    'trip/b/IMG_1.jpg': '1',
    'notes.txt': '2',
    'Notes (1).txt': '3',
    'notes (2).txt': '4',
    'v1.2/LICENSE': '5',
    'v1.2/LICENSE (1)': '6',
    photos: '7',
    'Photos (1)/a.jpg': '8',
    'photos (1)/b.jpg': '9',
    'music/c.mp3': '10',
    'music (1)': '11',
    'docs/Shown name.pdf': '12'
  })
})
