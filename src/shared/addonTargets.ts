// Stable @minecraft/server modules shipped by the corresponding Bedrock engine releases.
export const bedrockTargets = [
  { engine: '1.26.50', api: '2.10.0' },
  { engine: '1.26.40', api: '2.9.0' },
  { engine: '1.26.30', api: '2.8.0' },
  { engine: '1.21.100', api: '2.0.0' },
  { engine: '1.20.80', api: '1.10.0' }
] as const

// Newer NetEase releases declare the underlying Bedrock engine in their manifests.
export const neteaseTargets = [
  { sdk: '3.10', engine: '1.21.130' },
  { sdk: '3.9', engine: '1.21.120' },
  { sdk: '3.8', engine: '1.21.0' }
] as const
