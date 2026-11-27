import { expect, it } from 'vitest'
import { dataPackStarterMetadata, dataPackStarterPath } from './dataPackStarter'
import { resourcePackMetadata, suggestedResourcePackFormat } from './resourcePack'
import { checkPackMetadata } from './minecraftPackFormats'

it('requires both legacy fields for packs spanning the metadata transition', () => {
  const crossing = { description: '', min_format: 64, max_format: [97, 1], pack_format: 64, supported_formats: [64, 97] }
  expect(checkPackMetadata(crossing, 'resource', [97, 1])).toBe('valid')
  expect(checkPackMetadata(crossing, 'resource', [64, 0])).toBe('valid')
  expect(checkPackMetadata({ ...crossing, supported_formats: undefined }, 'resource', [97, 1])).toBe('invalid')
  expect(checkPackMetadata({ ...crossing, min_format: 65 }, 'resource', [97, 1])).toBe('invalid')
})

it('generates 26.3 resource and data pack format ranges', () => {
  expect(suggestedResourcePackFormat('26.3')).toBe(97)
  expect(resourcePackMetadata('26.3', 97, 'Test')).toEqual({ pack: { description: 'Test', min_format: [97, 1], max_format: [97, 1] } })
  expect(JSON.parse(dataPackStarterMetadata('26.3', 'Test'))).toEqual({ pack: { description: 'Test data pack', min_format: [121, 0], max_format: [121, 0] } })
  expect(dataPackStarterPath('26.3', 'datapacks/data/example/functions/start.mcfunction')).toBe('datapacks/data/example/function/start.mcfunction')
  expect(checkPackMetadata({ description: '', min_format: 97, max_format: 97 }, 'resource', [97, 1])).toBe('valid')
  expect(checkPackMetadata({ description: '', min_format: [97, 1], max_format: [97, 1] }, 'resource', [97, 1])).toBe('valid')
  for (const pack of [{ pack_format: 97 }, { min_format: [97, 0], max_format: [97, 0] }, { min_format: [97, 2], max_format: 97 }, { min_format: [97, 1] }, { min_format: '97', max_format: 97 }]) {
    expect(checkPackMetadata({ description: '', ...pack }, 'resource', [97, 1])).not.toBe('valid')
  }
  expect(resourcePackMetadata('1.21.1', 34, 'Test')).toEqual({ pack: { description: 'Test', pack_format: 34 } })
  expect(JSON.parse(dataPackStarterMetadata('1.20.1', 'Test')).pack.pack_format).toBe(15)
})

it('uses exact formats and function paths across supported release boundaries', () => {
  expect(JSON.parse(dataPackStarterMetadata('1.18.2', 'Test')).pack.pack_format).toBe(9)
  expect(JSON.parse(dataPackStarterMetadata('1.20.4', 'Test')).pack.pack_format).toBe(26)
  expect(JSON.parse(dataPackStarterMetadata('26.2', 'Test')).pack).toMatchObject({ min_format: [107, 1], max_format: [107, 1] })
  expect(suggestedResourcePackFormat('1.21.9')).toBe(69)
  expect(resourcePackMetadata('26.2', 88, '').pack).toEqual({ description: '', min_format: [88, 0], max_format: [88, 0] })
  expect(JSON.parse(dataPackStarterMetadata('26.4-snapshot-7', 'Test')).pack).toMatchObject({ min_format: [126, 0], max_format: [126, 0] })
  expect(resourcePackMetadata('26.4-snapshot-7', 102, '').pack).toEqual({ description: '', min_format: [102, 0], max_format: [102, 0] })
  const file = 'datapacks/example/data/test/functions/start.mcfunction'
  expect(dataPackStarterPath('1.20.6', file)).toBe(file)
  expect(dataPackStarterPath('1.21.1', file)).toBe('datapacks/example/data/test/function/start.mcfunction')
  expect(() => dataPackStarterMetadata('1.12.2', 'Test')).toThrow('没有可用的数据包格式')
})
