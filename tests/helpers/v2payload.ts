import { TEST_HUMAN_ID } from './testConfig.js'

export const TICKET_A = '709afc6a-4b8a-4b66-9c74-0c05a62ae19c'
export const TICKET_B = 'b21e0a3d-9f4c-4f0a-9d17-6f0c81ac3f22'
export const TICKET_C = '4f7c1b28-6d3e-4c9a-8b52-1e0d9a7f4c63'
export const LABEL_A = 'da2906b4-2183-48eb-b0d3-d445673f9940'
export const PROJECT_A = '36563f2b-b8d0-40dd-9511-ad776f387342'

export interface V2Options {
  event_id?: string | null
  event?: string
  entity_type?: string
  entity_id?: string
  /** `null` models an unusable actor: the key is left off entirely. */
  actor?: string | null
  created_by?: string | null
  ticket?: string | null
}

/**
 * A v2 work-item delivery. `entity_id` defaults to the ticket because that is what
 * an `issue` delivery looks like; pass `LABEL_A` with `entity_type: 'issue_label'`
 * to model a label change, where the two ids differ (FR-124).
 */
export function v2(options: V2Options): Record<string, unknown> {
  const ticket = options.ticket === undefined ? TICKET_A : options.ticket
  const data: Record<string, unknown> = {
    project_id: PROJECT_A,
    name: 'Wire the webhook handler',
    label_ids: [LABEL_A],
  }
  if (ticket !== null) data.id = ticket
  if (options.actor !== null) data.updated_by_id = options.actor ?? TEST_HUMAN_ID
  if (options.created_by !== null) data.created_by_id = options.created_by ?? TEST_HUMAN_ID
  const payload: Record<string, unknown> = {
    version: 'v2',
    delivery_id: 'd1',
    entity_id: options.entity_id ?? ticket,
    entity_type: options.entity_type ?? 'issue',
    event: options.event ?? 'workitem.updated',
    previous_attributes: { name: 'Wire the webhook handler' },
    data,
  }
  if (options.event_id !== null) {
    payload.event_id = options.event_id === undefined ? 'e1' : options.event_id
  }
  return payload
}
