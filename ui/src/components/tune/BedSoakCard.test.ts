import { describe, expect, it, vi } from 'vitest'
import { wantedBedSoakRunPaths } from '../../qidi/vo-bed-soak'

// The card's module only; its screen parts aren't needed to test which runs it reads.
vi.mock('../../state/printer', () => ({ client: {}, printer: {}, useObject: () => ({}) }))
vi.mock('./tune-dirs', () => ({ folders: {}, useFolder: () => ({ files: null }) }))
vi.mock('./BedSoakSetup', () => ({}))
vi.mock('./BedSoakRun', () => ({}))
vi.mock('./BedSoakPastRuns', () => ({}))
vi.mock('../ui', () => ({}))
vi.mock('../toast', () => ({}))
vi.mock('./HelpTip', () => ({}))

const { createRunLoader, loadRunBatches, pruneRuns, retryLiveRun, runsToRead } = await import('./BedSoakCard')
type Kept = Parameters<typeof pruneRuns>[0]

const run = null
const file = (filename: string, modified = 1) => ({ filename, path: `vo_bed_soak/${filename}`, modified })

describe('bed soak run selection', () => {
  it('keeps only the newest run for each target pair until Past runs opens', () => {
    const files = [
      file('20261201-100000-bed100-chamber45.jsonl'),
      file('20261202-100000-bed100-chamber45.jsonl'),
      file('20261203-100000-bed80.jsonl'),
    ]
    expect(wantedBedSoakRunPaths(files, false, '')).toEqual([
      'vo_bed_soak/20261203-100000-bed80.jsonl',
      'vo_bed_soak/20261202-100000-bed100-chamber45.jsonl',
    ])
    expect(wantedBedSoakRunPaths(files, true, '')).toEqual([
      'vo_bed_soak/20261203-100000-bed80.jsonl',
      'vo_bed_soak/20261202-100000-bed100-chamber45.jsonl',
      'vo_bed_soak/20261201-100000-bed100-chamber45.jsonl',
    ])
  })

  it('prioritizes an active run before it appears in the directory listing', () => {
    expect(wantedBedSoakRunPaths([], false, 'vo_bed_soak/live.jsonl')).toEqual(['vo_bed_soak/live.jsonl'])
  })

  it('loads the archive in bounded batches', async () => {
    let active = 0
    let most = 0
    const loaded: string[] = []
    await loadRunBatches(Array.from({ length: 10 }, (_, i) => file(`${i}.jsonl`)), async (item) => {
      active += 1
      most = Math.max(most, active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      loaded.push(item.filename)
      active -= 1
    })
    expect(most).toBe(4)
    expect(loaded).toHaveLength(10)
  })

  it('uses the newest modification and live mode after an overlapping read', async () => {
    let finishFirst!: (run: null) => void
    const first = new Promise<null>((resolve) => {
      finishFirst = resolve
    })
    const reads: { path: string; live: boolean }[] = []
    const kept = new Map()
    let count = 0
    const load = createRunLoader(
      async (path, live) => {
        reads.push({ path, live })
        return count++ === 0 ? first : null
      },
      (path, run) => kept.set(path, run),
    )

    const old = load('vo_bed_soak/run.jsonl', 1, false)
    await Promise.resolve()
    await load('vo_bed_soak/run.jsonl', 2, true)
    finishFirst(null)
    await old

    expect(reads).toEqual([
      { path: 'vo_bed_soak/run.jsonl', live: false },
      { path: 'vo_bed_soak/run.jsonl', live: true },
    ])
    expect(kept.get('vo_bed_soak/run.jsonl')?.modified).toBe(2)
  })
})

describe('bed soak run cache', () => {
  it('reads only runs that are new or changed since they were kept', () => {
    const kept: Kept = new Map([
      ['vo_bed_soak/a.jsonl', { modified: 10, run }],
      ['vo_bed_soak/b.jsonl', { modified: 20, run }],
    ])
    const files = [file('a.jsonl', 10), file('b.jsonl', 21), file('c.jsonl', 30)]
    expect(runsToRead(files, kept, null).map((f) => f.filename)).toEqual(['b.jsonl', 'c.jsonl'])
  })

  it('leaves the run being written to the live reads', () => {
    const kept: Kept = new Map()
    const files = [file('a.jsonl', 10), file('live.jsonl', 99)]
    expect(runsToRead(files, kept, 'vo_bed_soak/live.jsonl').map((f) => f.filename)).toEqual(['a.jsonl'])
    // Once it ends, a live read kept with an unknown listing time is read again.
    kept.set('vo_bed_soak/live.jsonl', { modified: NaN, run })
    expect(runsToRead(files, kept, null).map((f) => f.filename)).toEqual(['a.jsonl', 'live.jsonl'])
  })

  it('forgets deleted runs but not the one being written', () => {
    const kept: Kept = new Map([
      ['vo_bed_soak/a.jsonl', { modified: 10, run }],
      ['vo_bed_soak/gone.jsonl', { modified: 5, run }],
      ['vo_bed_soak/live.jsonl', { modified: NaN, run }],
    ])
    pruneRuns(kept, [file('a.jsonl', 10)], 'vo_bed_soak/live.jsonl')
    expect([...kept.keys()]).toEqual(['vo_bed_soak/a.jsonl', 'vo_bed_soak/live.jsonl'])
  })
})

describe('bed soak live run reads', () => {
  it('schedules no more reads once stopped, even from a read in flight', async () => {
    vi.useFakeTimers()
    let finish = () => {}
    const load = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    const stop = retryLiveRun(load, () => true)
    await vi.advanceTimersByTimeAsync(300)
    expect(load).toHaveBeenCalledTimes(1)
    // The live run's effect is cleaned up while its read is still out.
    stop()
    finish()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(load).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('reads again every 2 s while the run is short, up to five more times', async () => {
    vi.useFakeTimers()
    const load = vi.fn(async () => {})
    retryLiveRun(load, () => true)
    await vi.advanceTimersByTimeAsync(300 + 5 * 2000 + 10_000)
    expect(load).toHaveBeenCalledTimes(6)
    vi.useRealTimers()
  })
})
