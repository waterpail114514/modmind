export const maxPhotonProjectBytes = 4 * 1024 * 1024
export const photonPresets = {
  'crescent-trail': '双层弧光',
  'crystal-seal': '冰晶法阵',
  'sky-pillar': '预警光柱',
} as const
export type PhotonPreset = keyof typeof photonPresets
export type TagPath = Array<string | number>
export type NativeField = { key: string | number; type: string; count?: number; value?: string | number; editable: boolean }
export type NativeParameter = { label: string; path: TagPath; type: string; value: string|number; color?: boolean }
export type NativeObject = { index: number; name: string; type: string; uuid: string; parent: string; parameters: NativeParameter[] }
export type NativeTrack = { name: string; type: string; path: TagPath; parent: string; clips: { start: number; duration: number; path: TagPath }[]; signals: {time:number;name:string;path:TagPath}[] }
export interface NativeOverview {
  file: string; revision: string; version: number; objects: NativeObject[]; tracks: NativeTrack[]
  references: {value: string; path: TagPath}[]; referencesTruncated: boolean; markerCount: number; sectionCount: number
}
export interface FieldsPage { path: TagPath; fields: NativeField[]; total: number; revision: string; offset: number; parameters?: NativeParameter[] }
export const emitterNames: Record<string,string> = {empty:'分组',particle_emitter:'粒子',beam_emitter:'光束',trail_emitter:'拖尾',ara_trail_emitter:'Ara 拖尾',fx_instance:'特效实例'}
export const trackNames: Record<string,string> = {activator:'激活',animation:'动画',audio:'音频',group:'分组',signal:'信号',speed:'速度',control:'控制',post_process:'后处理'}
export const boundTrackTypes=['activator','animation','speed','control']
export const clipTrackTypes=['activator','audio','control','post_process']
