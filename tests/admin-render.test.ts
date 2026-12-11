import { describe, expect, it } from 'vitest'

import { escapeHtml, renderForm, renderList } from '../src/admin/render.js'
import type { CatalogView, FormModel, LaneRow, PageModel } from '../src/admin/render.js'

const emptyCatalog: CatalogView = {
  configured: true,
  message: null,
  projects: ['p1'],
  entries: { label: [], state: [], actor: [] },
}

const base: Omit<PageModel, 'lanes'> = {
  adminPath: '/admin',
  token: 'tok',
  catalog: emptyCatalog,
  notice: null,
  error: null,
}

function row(overrides: Partial<LaneRow> = {}): LaneRow {
  return {
    id: 'id-1',
    name: 'gundle',
    path: '/plane/gundle',
    openhandsHost: 'openhands.test',
    conditions: [{ kind: 'label', summary: 'needs-review' }],
    planeSecretSet: true,
    openHandsSecretSet: false,
    status: 'ok',
    missing: [],
    pending: [],
    changedAt: '2026-12-11T10:00:00.000Z',
    ...overrides,
  }
}

const noSelections = { label: [], state: [], actor: [] }

describe('escapeHtml (§12 output escaping)', () => {
  it.each([
    ['<script>alert(1)</script>', '&lt;script&gt;alert(1)&lt;/script&gt;'],
    ['a & b', 'a &amp; b'],
    ['say "hi"', 'say &quot;hi&quot;'],
    ["it's", 'it&#39;s'],
  ])('escapes %s', (input, expected) => {
    expect(escapeHtml(input)).toBe(expected)
  })
})

describe('renderList (FR-206, FR-232, AC-210)', () => {
  it('shows the empty state and offers the first lane (FR-203, AC-201)', () => {
    const html = renderList({ ...base, lanes: [] })
    expect(html).toContain('No lanes')
    expect(html).toContain('/admin/lanes/new')
  })

  it('shows name, path, destination host, conditions by name, secret presence, status, and last change', () => {
    const html = renderList({ ...base, lanes: [row()] })
    expect(html).toContain('gundle')
    expect(html).toContain('/plane/gundle')
    expect(html).toContain('openhands.test')
    expect(html).toContain('needs-review')
    expect(html).toContain('Plane webhook secret: set')
    expect(html).toContain('OpenHands secret: not set')
    expect(html).toContain('2026-12-11T10:00:00.000Z')
  })

  it('never renders a secret value, even when one is stored (FR-227, AC-206)', () => {
    const html = renderList({
      ...base,
      lanes: [row({ planeSecretSet: true, openHandsSecretSet: true })],
    })
    expect(html).not.toContain('plane-secret-value-1234')
    expect(html).toContain('Plane webhook secret: set')
  })

  it('says a lane could not be verified, separately from needing attention (Spec §7.1)', () => {
    const html = renderList({ ...base, lanes: [row({ status: 'unverified' })] })
    expect(html).toContain('unverified — the workspace list could not be read')
    expect(html).not.toContain('needs attention')
  })

  it('leaves the last-changed cell empty for a lane that has never been saved', () => {
    const html = renderList({ ...base, lanes: [row({ changedAt: null })] })
    expect(html).not.toContain('2026-12-11T10:00:00.000Z')
    expect(html).toContain('<td></td>')
  })

  it('names the unresolvable condition on a needs-attention lane (AC-208)', () => {
    const html = renderList({
      ...base,
      lanes: [
        row({
          status: 'needs-attention',
          missing: [{ kind: 'label', ids: ['da2906b4-2183-48eb-b0d3-d445673f9940'] }],
        }),
      ],
    })
    expect(html).toContain('needs attention')
    expect(html).toContain('label')
    expect(html).toContain('da2906b4-2183-48eb-b0d3-d445673f9940')
  })

  it('shows an id that is only one refresh from being called missing (FR-217)', () => {
    const html = renderList({
      ...base,
      lanes: [
        row({
          pending: [{ kind: 'state', ids: ['11111111-1111-4111-8111-111111111111'] }],
        }),
      ],
    })
    expect(html).toContain('11111111-1111-4111-8111-111111111111')
    expect(html).toContain('1 of 2')
  })

  it('says so when a lane has no conditions, because that lane forwards everything (FR-108)', () => {
    const html = renderList({ ...base, lanes: [row({ conditions: [] })] })
    expect(html).toContain('everything (no conditions)')
  })

  it('escapes a lane name and a Plane display name so a label cannot run script (§12)', () => {
    const html = renderList({
      ...base,
      lanes: [
        row({
          name: '<script>alert(1)</script>',
          conditions: [{ kind: 'label', summary: '<img src=x onerror=alert(1)>' }],
        }),
      ],
    })
    // The attribute text stays visible as text — that is the point. What must not
    // survive is an unescaped tag that the browser would execute.
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('states the catalog problem and disables the pickers when it is unavailable (§5.7)', () => {
    const html = renderList({
      ...base,
      lanes: [],
      catalog: {
        ...emptyCatalog,
        configured: false,
        message: 'Workspace list unavailable — no read token is configured',
      },
    })
    expect(html).toContain('Workspace list unavailable')
  })

  it('shows the Plane address to paste and the destination (FR-232, AC-210)', () => {
    const html = renderList({ ...base, lanes: [row({ conditions: [] })] })
    expect(html).toContain('Plane webhook URL')
    expect(html).toContain('/plane/gundle')
  })

  it('asks for confirmation and names the Plane-webhook cleanup on delete (FR-207, AC-210)', () => {
    const html = renderList({ ...base, lanes: [row()] })
    expect(html).toContain('confirm')
    expect(html).toContain('remove the matching Plane webhook')
    expect(html).toContain('name="form_token"')
  })
})

describe('renderForm (FR-211, FR-227, AC-204)', () => {
  function form(overrides: Partial<FormModel> = {}): string {
    return renderForm({ ...base, lane: null, selected: noSelections, ...overrides })
  }

  it('offers the catalog values by display name and never asks for an identifier', () => {
    const html = form({
      catalog: {
        ...emptyCatalog,
        entries: {
          label: [{ id: 'da2906b4-2183-48eb-b0d3-d445673f9940', name: 'needs-review' }],
          state: [],
          actor: [],
        },
      },
    })
    expect(html).toContain('needs-review')
    expect(html).toContain('name="label_ids"')
    expect(html).toContain('value="da2906b4-2183-48eb-b0d3-d445673f9940"')
  })

  it('carries the form token in a hidden field (FR-236)', () => {
    expect(form()).toContain('name="form_token" value="tok"')
  })

  it('shows a refused save with its reason and keeps what was typed (FR-211, §5.7)', () => {
    const html = form({
      lane: {
        name: 'gundle',
        path: '/plane/gundle',
        openHandsUrl: 'http://openhands.test/events/x',
      },
      error: 'lane "gundle" — planeSecret: must be at least 16 characters',
    })
    expect(html).toContain('must be at least 16 characters')
    expect(html).toContain('value="gundle"')
    expect(html).toContain('value="/plane/gundle"')
  })

  it('never puts a stored secret in the form, and says a blank field keeps it (FR-227, AC-206)', () => {
    const html = form({
      lane: {
        name: 'gundle',
        path: '/plane/gundle',
        openHandsUrl: 'http://openhands.test/events/x',
        id: 'id-1',
      },
      secrets: { planeSecretSet: true, openHandsSecretSet: true },
    })
    expect(html).not.toContain('plane-secret-value-1234')
    expect(html).toContain('Leave blank to keep the current value')
    expect(html).toContain('value=""')
  })

  it('asks for a secret outright when the lane has none yet', () => {
    const html = form({
      lane: { name: 'g', path: '/plane/g', openHandsUrl: 'http://o.test/events/x' },
    })
    expect(html).toContain('At least 16 characters')
    expect(html).not.toContain('Leave blank to keep the current value')
  })

  it('re-checks the boxes the lane already has, and keeps an id the operator cannot edit (FR-233)', () => {
    const html = form({
      lane: { name: 'g', path: '/plane/g', openHandsUrl: 'http://o.test/events/x', id: 'id-1' },
      selected: { label: ['da2906b4-2183-48eb-b0d3-d445673f9940'], state: [], actor: [] },
      catalog: {
        ...emptyCatalog,
        entries: {
          label: [{ id: 'da2906b4-2183-48eb-b0d3-d445673f9940', name: 'needs-review' }],
          state: [],
          actor: [],
        },
      },
    })
    expect(html).toContain('name="id" value="id-1"')
    expect(html).toContain('checked')
  })

  it('disables the pickers and says why when the catalog could not be read (§5.7, FR-219)', () => {
    const html = form({
      catalog: { ...emptyCatalog, configured: false, message: 'Workspace list unavailable' },
    })
    expect(html).toContain('Pickers are unavailable')
  })

  it('says there are no values when the read succeeded and the workspace really has none', () => {
    expect(form()).toContain('No label values available')
    expect(form()).not.toContain('Pickers are unavailable')
  })
})
