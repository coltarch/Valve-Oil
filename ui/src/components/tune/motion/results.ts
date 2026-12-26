// Shake&Tune's saved results for Motion: each tool's folder in config/vo_shaketune/, its results newest first, and
// the newest one read for the tool rail. A result file never changes once written, so a read is kept by its path, and
// the browser may keep the file too.
import { useEffect, useMemo, useRef, useState } from 'react'
import { client } from '../../../state/printer'
import { useFolder } from '../tune-dirs'
import { parseResult, resultEntries, resultTool, SHAKETUNE_ROOT, shakeTuneFolder, type ResultEntry, type ShakeTuneResult, type ShakeTuneTool } from '../shaketune'
import { t } from '../../../i18n'

/**
 * Reads kept by path, the most recently used last, up to `size` of them. A parsed vibrations result holds about a
 * megabyte, so a tab that browses many results keeps only the last few; one dropped is read again when opened.
 */
export class PathCache<T> {
  private map = new Map<string, Promise<T>>()

  constructor(
    private read: (path: string) => Promise<T>,
    readonly size = 6,
  ) {}

  get(path: string): Promise<T> {
    let p = this.map.get(path)
    if (p) {
      this.map.delete(path)
      this.map.set(path, p)
      return p
    }
    p = this.read(path)
    this.map.set(path, p)
    p.catch(() => {
      if (this.map.get(path) === p) this.map.delete(path)
    })
    while (this.map.size > this.size) this.map.delete(this.map.keys().next().value!)
    return p
  }

  delete(path: string) {
    this.map.delete(path)
  }

  /** Forgets the reads under `folder` whose files are no longer listed in it. */
  keepOnly(folder: string, paths: ReadonlySet<string>) {
    for (const path of [...this.map.keys()]) if (path.startsWith(`${folder}/`) && !paths.has(path)) this.map.delete(path)
  }

  has(path: string) {
    return this.map.has(path)
  }
}

const cache = new PathCache<ShakeTuneResult>(async (path) => {
  // A result's name is its time, so the file never changes; the browser's own cache may answer.
  const r = await fetch(client.fileUrl(SHAKETUNE_ROOT, path))
  if (!r.ok) throw new Error(t('tune.shaketune.read_failed', { status: r.status }))
  const parsed = parseResult(await r.json(), resultTool(path) ?? undefined)
  if (!parsed) throw new Error(t('tune.shaketune.not_a_result'))
  return parsed
})

/** Deletes a result through Moonraker's server.files.delete_file. */
export const deleteResult = (path: string) => {
  cache.delete(path)
  return client.call('server.files.delete_file', { path: `${SHAKETUNE_ROOT}/${path}` })
}

export const resultUrl = (path: string) => client.fileUrl(SHAKETUNE_ROOT, path)

/** A tool's results, newest first, from the folder listing every card showing the tool shares. */
export function useResults(tool: ShakeTuneTool) {
  const folder = shakeTuneFolder(tool)
  const { files, loading } = useFolder(SHAKETUNE_ROOT, folder)
  const entries = useMemo<ResultEntry[]>(() => resultEntries(tool, (files ?? []).map((f) => ({ filename: f.name, modified: f.modified }))), [tool, files])
  useEffect(() => {
    if (files) cache.keepOnly(folder, new Set(files.map((f) => f.path)))
  }, [folder, files])
  return { entries, loading }
}

/** Files read from their paths, in order; null while they load. */
export function useReads<T>(cache: PathCache<T>, paths: string[]) {
  const key = paths.join('\n')
  const [state, setState] = useState<{ key: string; results: T[]; error: string | null } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    Promise.all(key.split('\n').map((path) => cache.get(path))).then(
      (results) => live && setState({ key, results, error: null }),
      (e: Error) => live && setState({ key, results: [], error: e.message }),
    )
    return () => {
      live = false
    }
  }, [cache, key])
  return state?.key === key ? state : null
}

/** A run's results read from their paths, in order; null while they load. */
export const useRunResults = (paths: string[]) => useReads(cache, paths)

/** Calls `show` with a session's result once it ends with a new one. */
export function useFinished(last: string | null, active: boolean, show: (path: string) => void) {
  const seen = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (seen.current !== undefined && last && last !== seen.current && !active) show(last)
    seen.current = last
    // Not again when only `show` changes, which is a new function each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, active])
}
