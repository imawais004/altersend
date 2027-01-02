import { beforeEach, expect, it, vi } from 'vitest'
import { unzipSync } from 'fflate'
import { connect, type Connection } from './transfer'
import { ZipDownload } from './transfer/storage'
import { triggerDownload } from './transfer/storage/saveFile'
import { useReceiveViewModel } from './useReceiveViewModel'

vi.mock('react', () => ({
  useState: (initial: unknown) => [initial, () => {}],
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (effect: () => void) => effect()
}))
vi.mock('@altersend/locales', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./transfer', () => ({ connect: vi.fn(), connectErrorCode: () => null }))
vi.mock('./transfer/storage/streamClient', () => ({ streamReady: async () => false }))
vi.mock('./transfer/storage/saveFile', () => ({ triggerDownload: vi.fn() }))

const offers = ['a', 'b', 'c'].map((id) => ({ id, name: id, path: `/${id}`, size: 1 }))
const requested: string[] = []
const broken = new Set<string>()
let dropAt = ''

const download: Connection['download'] = async (offer, handlers) => {
  requested.push(offer.id)
  if (offer.id === dropAt) return vi.mocked(connect).mock.calls[0][1].onClosed?.()
  if (broken.has(offer.id)) throw new Error('Transfer cancelled by sender')
  handlers.onDone?.(offer.name, 1, new File([offer.id], offer.name))
}

async function open() {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- react is mocked above
  const vm = useReceiveViewModel()
  await vi.waitFor(() => expect(connect).toHaveResolved())
  return async () => {
    requested.length = 0
    vi.mocked(triggerDownload).mockClear()
    vm.downloadAll()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const blob = vi.mocked(triggerDownload).mock.calls[0]?.[0] as Blob | undefined
    const saved = blob && Object.keys(unzipSync(new Uint8Array(await blob.arrayBuffer())))
    return { requested: [...requested], saved }
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  broken.clear()
  dropAt = ''
  vi.stubGlobal('window', {
    location: { hash: `#${'a'.repeat(64)}`, pathname: '/' },
    history: { replaceState: () => {} }
  })
  const connection = { offers, texts: [], isOnlineLink: false, download, close: () => {} }
  vi.mocked(connect)
    .mockReset()
    .mockResolvedValue(connection as unknown as Connection)
})

it('saves the files that arrived and retries only the one that failed', async () => {
  const downloadAll = await open()
  broken.add('b')
  expect(await downloadAll()).toEqual({ requested: ['a', 'b', 'c'], saved: ['a', 'c'] })
  broken.clear()
  expect(await downloadAll()).toEqual({ requested: ['b'], saved: ['b'] })
})

it.each(['addFile', 'finish'] as const)('retries every file when %s fails', async (method) => {
  const downloadAll = await open()
  const spy = vi.spyOn(ZipDownload.prototype, method)
  if (method === 'addFile') spy.mockResolvedValueOnce()
  spy.mockRejectedValueOnce(new Error('disk full'))
  expect((await downloadAll()).saved).toBeUndefined()
  spy.mockRestore()
  expect(await downloadAll()).toEqual({ requested: ['a', 'b', 'c'], saved: ['a', 'b', 'c'] })
})

it('saves no ZIP when every file fails', async () => {
  const downloadAll = await open()
  for (const { id } of offers) broken.add(id)
  expect(await downloadAll()).toEqual({ requested: ['a', 'b', 'c'], saved: undefined })
})

it('saves the files that arrived before the sender disconnected', async () => {
  const downloadAll = await open()
  dropAt = 'b'
  expect(await downloadAll()).toEqual({ requested: ['a', 'b'], saved: ['a'] })
})
