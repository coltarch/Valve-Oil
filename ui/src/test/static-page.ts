// The page a test in Node needs before the app's modules load: an address, storage in memory, and a window. Import it
// before anything from the app.
import { vi } from 'vitest'

const values = new Map<string, string>()
const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v), removeItem: (k: string) => void values.delete(k) }
const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
vi.stubGlobal('location', new URL('http://printer.test/valve-oil/'))
vi.stubGlobal('localStorage', storage)
vi.stubGlobal('window', { matchMedia: () => media, addEventListener: () => {}, removeEventListener: () => {}, localStorage: storage })
