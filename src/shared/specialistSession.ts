import type { AiOutputEvent, PipelineEvent } from './types'

export const specialistGapNoticePrefix = 'specialist-trail-gap:'

/**
 * Durable, per-specialist trajectory. It reuses the workbench event shapes so the
 * reader can replay a specialist with the exact same reducer as the main turn.
 */
export interface SpecialistSessionHeader {
  taskId: string
  key: string
  skill: string
  request: string
  acceptance: string
  inputs: string[]
  outputs: string[]
  sourceDirectory?: string
  model: string
  startedAt: string
  finishedAt?: string
  phase: 'queued' | 'running' | 'ready' | 'draft' | 'completed' | 'failed' | 'interrupted'
  peer?: 'A' | 'B'
  /** Receipt summary; the fallback when an older receipt kept no trajectory. */
  summary?: string
  error?: string
}

export type SpecialistSessionEvent =
  | { kind: 'output'; payload: AiOutputEvent }
  | { kind: 'progress'; payload: PipelineEvent }

export interface SpecialistSessionPage {
  header: SpecialistSessionHeader
  events: SpecialistSessionEvent[]
  /** Index of the next event to request; equal to `total` when caught up. */
  nextOffset: number
  total: number
  /** One or more events were omitted or unreadable. Later events may still be present. */
  truncated: boolean
  /** The owning run is no longer live; the reader must stop polling. */
  finished: boolean
  bytes: number
}
