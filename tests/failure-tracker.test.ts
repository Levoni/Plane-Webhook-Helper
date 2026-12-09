import { describe, expect, it } from 'vitest'

import { FailureTracker } from '../src/failure-tracker.js'

describe('FailureTracker', () => {
  it('starts ok with no history', () => {
    expect(new FailureTracker(3).snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: null,
    })
  })

  it('stays ok below the threshold', () => {
    const tracker = new FailureTracker(3)
    tracker.recordFailure(401)
    tracker.recordFailure(401)
    expect(tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 2,
      last_upstream_status: 401,
    })
  })

  it('goes degraded at the threshold', () => {
    const tracker = new FailureTracker(3)
    for (let attempt = 0; attempt < 3; attempt += 1) tracker.recordFailure(401)
    expect(tracker.snapshot()).toEqual({
      status: 'degraded',
      consecutive_forward_failures: 3,
      last_upstream_status: 401,
    })
  })

  it('records null status for timeouts and unreachable upstreams', () => {
    const tracker = new FailureTracker(1)
    tracker.recordFailure(null)
    expect(tracker.snapshot()).toEqual({
      status: 'degraded',
      consecutive_forward_failures: 1,
      last_upstream_status: null,
    })
  })

  it('clears on the next success', () => {
    const tracker = new FailureTracker(2)
    tracker.recordFailure(502)
    tracker.recordFailure(502)
    expect(tracker.snapshot().status).toBe('degraded')
    tracker.recordSuccess(200)
    expect(tracker.snapshot()).toEqual({
      status: 'ok',
      consecutive_forward_failures: 0,
      last_upstream_status: 200,
    })
  })

  it('does not count a 200 with matched = 0 as a failure', () => {
    const tracker = new FailureTracker(1)
    tracker.recordSuccess(200)
    expect(tracker.snapshot().status).toBe('ok')
  })
})
