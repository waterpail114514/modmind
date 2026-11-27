import type { FeatureFilePreview as HostPreview } from '../../src/renderer/src/featurePlugins'

export default (window as unknown as { __modmindFeatureHost: { FeatureFilePreview: typeof HostPreview } }).__modmindFeatureHost.FeatureFilePreview
