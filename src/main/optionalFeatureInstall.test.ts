import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dialog, type BrowserWindow } from 'electron'
import type { FeaturePluginService } from './featurePluginService'
import type { FeatureStoreService } from './featureStoreService'
import { requestOptionalComponent } from './optionalFeatureInstall'
import { selectServerPackEngine } from '../shared/serverPackEngine'

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))
const engine = 'server-pack-runtime', data = 'server-pack-runtime-data'
const parent = {} as BrowserWindow
function fixture(installed: string[] = []) {
  const enabled = new Set<string>()
  const records = installed.map(id => ({ id, manifest: { dependencies: id === engine ? [data] : [] } }))
  const entries = [engine, data].map(id => ({ id, release: { dependencies: id === engine ? [data] : [], size: 1024 * 1024 } }))
  const plugins = { list: () => records, enabled: (id: string) => enabled.has(id), setEnabled: vi.fn(async (id: string) => { enabled.add(id) }) }
  const store = { snapshot: () => ({ entries }), refresh: vi.fn(async () => ({ entries })), installOfficial: vi.fn(async (id: string) => { enabled.add(id) }) }
  const run = (assertCurrent = () => {}) => requestOptionalComponent(engine, plugins as unknown as FeaturePluginService, store as unknown as FeatureStoreService, parent, assertCurrent)
  return { enabled, store, plugins, run }
}

describe('optional server packaging engine', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('defaults to the built-in engine and checks explicit requests before Java preparation', () => {
    expect(selectServerPackEngine(undefined, 1, false)).toBe('internal')
    expect(selectServerPackEngine('internal', 1, true)).toBe('internal')
    expect(selectServerPackEngine('serverpackcreator', 0, false)).toBe('internal')
    expect(selectServerPackEngine(undefined, 1, true)).toBe('serverpackcreator')
    expect(() => selectServerPackEngine('serverpackcreator', 1, false)).toThrow('服务端打包组件')
  })

  it('shows both archive sizes and installs nothing on cancel', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })
    const { store, run } = fixture()
    expect(await run()).toBe(false)
    expect(dialog.showMessageBox).toHaveBeenCalledWith(parent, expect.objectContaining({ detail: expect.stringContaining('2.0 MiB') }))
    expect(store.installOfficial).not.toHaveBeenCalled()
  })

  it('installs missing components in dependency order only on the first use', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
    const { store, run } = fixture()
    expect(await run()).toBe(true)
    expect(await run()).toBe(true)
    expect(store.installOfficial.mock.calls).toEqual([[data], [engine]])
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
  })

  it('reuses installed components offline and checks the project after confirmation', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
    const { store, plugins, run } = fixture([engine, data])
    const changed = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error('项目已切换') })
    await expect(run(changed)).rejects.toThrow('项目已切换')
    expect(plugins.setEnabled).not.toHaveBeenCalled()
    expect(await run()).toBe(true)
    expect(plugins.setEnabled.mock.calls).toEqual([[data, true], [engine, true]])
    expect(store.refresh).not.toHaveBeenCalled()
  })
})
