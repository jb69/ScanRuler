// SPDX-License-Identifier: AGPL-3.0-only
// reverse.body.review against what a size-ranked list of places missed: a
// hole the scan shows as a circular rim that the model has not cut (the
// last nose cone's drain hole), named under rims and held against the
// target until it is cut or skipped by name; and the volume the compare
// cannot call inside or outside where the scan is open, named under
// unsure instead of dropped. Headless, on a 40 mm box scan.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { boxMesh } from '../../../tests/helpers'
import { run, startHeadless, stlBytes, type Headless } from '../../../tests/commandKit'
import { createReverseSession, installReverseSession, type ReverseSession } from '../app/reSession'
import { ReClient } from '../core/reClient'
import { localKernel } from './reLocal'
import plugin from '../plugin'
import { resetReverse } from './reReset'

vi.setConfig({ testTimeout: 240_000 })

/** The box's triangles less those whose centre `drop` takes. */
function boxWithout(drop: (cx: number, cy: number, cz: number) => boolean): Float32Array {
  const all = boxMesh(40, 80)
  const kept: number[] = []
  for (let i = 0; i < all.length; i += 9) {
    const cx = (all[i] + all[i + 3] + all[i + 6]) / 3
    const cy = (all[i + 1] + all[i + 4] + all[i + 7]) / 3
    const cz = (all[i + 2] + all[i + 5] + all[i + 8]) / 3
    if (!drop(cx, cy, cz)) for (let k = 0; k < 9; k++) kept.push(all[i + k])
  }
  return Float32Array.from(kept)
}

type Review = {
  places: { kind: string; deep?: true }[]
  volume: { unsure: { volume: number }; smallestSeen: number }
  unsure?: { regions: { mm3: number; check: string }[]; say: string }
  noScan?: { area: number; say: string }
  rims?: { open: { rim: number; at: number[]; radius: number }[] }
  rimsWhy?: string
  target: { met: boolean; openRims?: unknown[]; next?: string } | null
}

let headless: Headless
let session: ReverseSession
const stops: (() => void)[] = []

const block = async () => {
  await run('reverse.feature.add', { feature: { kind: 'sketch', name: 'Plate', plane: { kind: 'world', axis: 'z', offset: -20 }, sketch: { shapes: [{ kind: 'rectangle', id: 1, center: [0, 0], size: [40, 40], fixed: true }] } } })
  await run('reverse.feature.add', { feature: { kind: 'extrude', name: 'Block', sketchId: 'Plate', regions: 'all', extent: { kind: 'distance', from: 0, to: 40 }, op: 'new' } })
}

describe('reverse.body.review: rims and unsure volume', () => {
  beforeAll(async () => {
    plugin.install?.()
    headless = await startHeadless()
    session = createReverseSession({ sceneRef: { current: null }, kernel: () => new ReClient(localKernel()) })
    stops.push(installReverseSession(session), session.watch())
  }, 120_000)
  afterAll(() => {
    for (const stop of stops) stop()
    headless?.stop()
  })

  it('names a hole the scan shows and the model has not cut, holds it against the target, and lets it go once cut or skipped', async () => {
    // A Ø8 hole in the top face at (8, 8).
    const scan = boxWithout((x, y, z) => z > 19.99 && Math.hypot(x - 8, y - 8) < 4)
    await run('scan.open', { bytes: stlBytes(scan), name: 'holed.stl', discard: true })
    await resetReverse()
    await block()
    await run('reverse.plan.set', { archetype: 'machined', regions: [{ name: 'Block', at: [0, 0, 0] }], target: { withinT: 50, tolerance: 0.5 } })
    await run('reverse.plan.tick', { region: 'Block', feature: 'Block' })
    const first = await run<Review>('reverse.body.review', { tolerance: 0.5, cell: 1, picture: false })
    expect(first.rimsWhy).toBeUndefined()
    expect(first.rims?.open).toHaveLength(1)
    const rim = first.rims!.open[0]
    expect(rim.at[0]).toBeCloseTo(8, 0)
    expect(rim.at[1]).toBeCloseTo(8, 0)
    expect(rim.radius).toBeGreaterThan(3.5)
    expect(rim.radius).toBeLessThan(4.5)
    expect(first.target?.met).toBe(false)
    expect(first.target?.openRims).toHaveLength(1)
    expect(first.target?.next).toMatch(/circular rim .* closed over by the model/)

    // Cut, the rim is open in the model too.
    await run('reverse.feature.add', { feature: { kind: 'sketch', name: 'Drain', plane: { kind: 'world', axis: 'z', offset: 20 }, sketch: { shapes: [{ kind: 'circle', center: [8, 8], radius: 4, fixed: true }] } } })
    await run('reverse.feature.add', { feature: { kind: 'extrude', name: 'Drain hole', sketchId: 'Drain', regions: 'all', extent: { kind: 'distance', from: 0, to: -5 }, op: 'cut' } })
    const cut = await run<Review>('reverse.body.review', { tolerance: 0.5, cell: 1, picture: false })
    expect(cut.rims).toBeUndefined()
    expect(cut.target?.openRims).toBeUndefined()

    // Or, uncut, skipped by name in the plan.
    await run('reverse.feature.remove', { feature: 'Drain hole' })
    await run('reverse.plan.set', { archetype: 'machined', regions: [{ name: 'Block', at: [0, 0, 0] }, { name: 'Scan gap', at: [8, 8, 20] }], target: { withinT: 50, tolerance: 0.5 } })
    await run('reverse.plan.tick', { region: 'Scan gap', skip: 'a gap the scanner left' })
    const skipped = await run<Review>('reverse.body.review', { tolerance: 0.5, cell: 1, picture: false })
    expect(skipped.rims?.open).toHaveLength(1)
    expect(skipped.target?.openRims).toBeUndefined()
  })

  it('says where the model stands in for scan the scanner never saw', async () => {
    // The top face gone: the volume error takes the model's top in its place.
    const scan = boxWithout((_x, _y, z) => z > 19.99)
    await run('scan.open', { bytes: stlBytes(scan), name: 'open.stl', discard: true })
    await resetReverse()
    await block()
    const review = await run<Review>('reverse.body.review', { tolerance: 0.5, cell: 1, picture: false })
    expect(review.volume.smallestSeen).toBeGreaterThan(0)
    expect(review.volume.unsure).toBeDefined()
    // About the 40 × 40 top, less the band the rims already hold.
    expect(review.noScan?.area).toBeGreaterThan(800)
    expect(review.noScan?.area).toBeLessThan(1700)
    expect(review.noScan?.say).toMatch(/reads the model against itself/)
  })
})
