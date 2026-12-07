import * as icons from 'lucide-react'
import type { FeaturePluginRecord } from '../../shared/featurePlugins'
import { resolveFeatureContributions } from './featureContributions'

export function resolveFeatureModule(record: FeaturePluginRecord, exports: Record<string, unknown>) {
  return resolveFeatureContributions(record, exports, name => (icons as unknown as Record<string, icons.LucideIcon>)[name] ?? icons.Puzzle)
}
