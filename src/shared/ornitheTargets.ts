// Ornithe Gen2 official metadata. Values are the Nests build where needed.
export const ornitheTargets = {
  '1.13.1': 0, '1.13': 0, '1.11.1': 0, '1.10.1': 0,
  '1.9.3': 0, '1.9.2': 0, '1.9.1': 0,
  '1.8.7': 0, '1.8.6': 0, '1.8.5': 0, '1.8.4': 0, '1.8.3': 0, '1.8.2': 0, '1.8.1': 3,
  '1.7.9': 7, '1.7.8': 7, '1.7.7': 3, '1.7.6': 7, '1.7.5': 5, '1.7.4': 5, '1.7.3': 3
} as const

export const ornitheLoaderVersion = '0.20.1'
export const ornitheFeatherBuild = 2
export const ornithePloceusVersion = '1.18.4'
export const ornitheTemplateSource = 'https://github.com/OrnitheMC/ornithe-mod-template/tree/60988525b70dcabdc72abbfbae0864697b2cc165'

export function isOrnitheTarget(version: string): version is keyof typeof ornitheTargets {
  return Object.prototype.hasOwnProperty.call(ornitheTargets, version)
}
