import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'
import { LoadingPanel } from './LoadingPanel.jsx'
import { ErrorPanel } from './ErrorPanel.jsx'
import { withTimeout } from '../lib/withTimeout.js'

const PAGE_SIZE_OPTIONS = [10, 20, 50]
const DEFAULT_PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

// Hard upper bound on the catalog query and lookups. Steady-state PostgREST
// runs in <1 s; 30 s leaves comfortable slack for a free-tier project that
// has just woken from idle on a tab-switch return without making a genuine
// hang feel indefinite. Without this the page sat on a spinner forever
// after returning from another browser tab (cold project + no timeout).
const CATALOG_QUERY_TIMEOUT_MS = 30_000

// Module-scope cache for the lookup tables. They almost never change in a
// single browser session, so refetching on every CatalogBrowser mount (e.g.
// every navigation between / and /app/catalog) just adds three round-trips
// to a Supabase project that may have just woken from a free-tier sleep.
// One promise, shared forever.
let lookupsPromise = null
function loadLookups() {
  if (!lookupsPromise) {
    lookupsPromise = withTimeout(
      Promise.all([
        supabase.from('libraries').select('id, name').order('name'),
        supabase.from('materials').select('id, name').order('name'),
        supabase.from('subjects').select('id, name').order('name'),
      ]),
      CATALOG_QUERY_TIMEOUT_MS,
      'Loading catalog lookups timed out.',
    ).catch((e) => {
      // Don't poison the cache: clear it on failure so the next mount retries.
      lookupsPromise = null
      throw e
    })
  }
  return lookupsPromise
}

// Tiny debounce hook so a fast typist doesn't fire one PostgREST query per
// keystroke. 300ms is the sweet spot between perceived snappiness and
// avoiding redundant in-flight requests.
function useDebouncedValue(value, delayMs) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(t)
  }, [value, delayMs])
  return debounced
}

// Build the list of page numbers to render in the pager, with a sliding
// window of `windowSize` around the current page and ellipses on either
// side. Returns an array of numbers and the literal string '...'.
function buildPageWindow(currentPage, totalPages, windowSize = 2) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i)
  }
  const pages = new Set([0, totalPages - 1, currentPage])
  for (let i = 1; i <= windowSize; i++) {
    if (currentPage - i >= 0) pages.add(currentPage - i)
    if (currentPage + i <= totalPages - 1) pages.add(currentPage + i)
  }
  const sorted = [...pages].sort((a, b) => a - b)
  const out = []
  for (let i = 0; i < sorted.length; i++) {
    out.push(sorted[i])
    if (i < sorted.length - 1 && sorted[i + 1] - sorted[i] > 1) {
      out.push('...')
    }
  }
  return out
}

/**
 * Catalog browser that hits Supabase directly (RLS handles auth scope).
 * Server-side filtering + pagination satisfies the <= 2 s NFR (3.2).
 *
 * onItemAction: (libraryItem) => ReactNode — optional per-row action button (e.g. Borrow).
 */
export function CatalogBrowser({ defaultLibraryId = '', onItemAction = null, embedded = false }) {
  const [libraries, setLibraries] = useState([])
  const [materials, setMaterials] = useState([])
  const [subjects, setSubjects] = useState([])

  const [filters, setFilters] = useState({
    libraryId: defaultLibraryId,
    materialId: '',
    subjectId: '',
  })
  // If the parent passes defaultLibraryId from an async source (e.g.
  // `profile?.library_id` while AuthProvider is still loading) the initial
  // value above is '' and the dropdown never snaps to the user's library.
  // Sync once the parent gives us a real id, but only when the user hasn't
  // already changed the filter manually — checking against an empty value
  // here is a good-enough proxy for "still on initial state".
  useEffect(() => {
    if (defaultLibraryId && !filters.libraryId) {
      setFilters((f) => ({ ...f, libraryId: defaultLibraryId }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultLibraryId])
  // Search input is decoupled from the fetch effect: the raw value drives the
  // input, the debounced value drives the query.
  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)

  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [page, setPage] = useState(0)
  const [items, setItems] = useState([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  // Bumped by the Retry button to re-fire the main query effect without
  // the user having to change a filter or refresh the whole page.
  const [retryTick, setRetryTick] = useState(0)

  useEffect(() => {
    let cancel = false
    loadLookups()
      .then(([lib, mat, sub]) => {
        if (cancel) return
        setLibraries(lib.data ?? [])
        setMaterials(mat.data ?? [])
        setSubjects(sub.data ?? [])
      })
      .catch(() => {
        // Lookups failing is non-fatal — the dropdowns just stay empty and
        // the user can still browse with the search box. Ignore.
      })
    return () => { cancel = true }
  }, [])

  useEffect(() => {
    let cancel = false
    setLoading(true)
    setError(null)

    const from = page * pageSize
    const to = from + pageSize - 1

    // !inner forces an INNER JOIN so embedded-table filters actually drop parent rows.
    // count: 'estimated' avoids a full COUNT(*) on every fetch — at our data
    // size pg_class.reltuples is plenty accurate and an order of magnitude
    // cheaper than 'exact'.
    let query = supabase
      .from('library_items')
      .select(
        `id, library_id,
         library:libraries(id, name),
         catalog_item:catalog_items!inner(id, title, author, isbn, material:materials(id, name), subject:subjects(id, name)),
         copies(id, status)`,
        { count: 'estimated' },
      )
      .order('id', { ascending: true })
      .range(from, to)

    if (filters.libraryId) query = query.eq('library_id', filters.libraryId)
    if (filters.materialId) query = query.eq('catalog_item.material_id', filters.materialId)
    if (filters.subjectId) query = query.eq('catalog_item.subject_id', filters.subjectId)

    if (debouncedSearch.trim()) {
      const term = `%${debouncedSearch.trim()}%`
      query = query.or(
        `title.ilike.${term},author.ilike.${term},isbn.ilike.${term}`,
        { referencedTable: 'catalog_item' },
      )
    }

    const t0 = performance.now()
    withTimeout(
      query,
      CATALOG_QUERY_TIMEOUT_MS,
      'Loading the catalog is taking longer than expected. Tap Retry to try again.',
    )
      .then(({ data, count: total, error: err }) => {
        if (cancel) return
        console.log('[catalog] query done', {
          elapsed_ms: Math.round(performance.now() - t0),
          rows: data?.length ?? 0,
          ok: !err,
        })
        if (err) setError(err.message)
        else {
          setItems(data ?? [])
          setCount(total ?? 0)
          // Clamp page if the filter we just applied shrunk the result set
          // below the current page index. Without this clamp the "Showing
          // X–Y of Z" line went nonsensical (start beyond count) and the
          // pager kept the user stranded on an empty page.
          const newTotalPages = Math.max(1, Math.ceil((total ?? 0) / pageSize))
          if (page > newTotalPages - 1) setPage(newTotalPages - 1)
        }
        setLoading(false)
      })
      .catch((e) => {
        if (cancel) return
        console.warn('[catalog] query timed out / threw', e?.message ?? e)
        setError(e?.message ?? 'Could not load the catalog.')
        setLoading(false)
      })

    return () => { cancel = true }
  }, [filters, debouncedSearch, page, pageSize, retryTick])

  const totalPages = useMemo(() => Math.max(1, Math.ceil(count / pageSize)), [count, pageSize])
  const pageWindow = useMemo(() => buildPageWindow(page, totalPages), [page, totalPages])
  const rangeStart = count === 0 ? 0 : page * pageSize + 1
  const rangeEnd = Math.min(count, (page + 1) * pageSize)

  const setFilter = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }))
    setPage(0)
  }

  const onSearchChange = (value) => {
    setSearchInput(value)
    setPage(0)
  }

  const onPageSizeChange = (value) => {
    setPageSize(value)
    setPage(0)
  }

  const availableCopies = (copies = []) =>
    copies.filter((c) => c.status === 'available').length

  return (
    <section className={embedded ? '' : 'card'}>
      {!embedded && <h2 className="card__title">Catalog</h2>}

      <div className="filter-bar">
        <div className="field">
          <label htmlFor="search">Search title, author or ISBN</label>
          <input
            id="search"
            type="search"
            placeholder="e.g. Wijesinha"
            value={searchInput}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="library">Library</label>
          <select
            id="library"
            value={filters.libraryId}
            onChange={(e) => setFilter('libraryId', e.target.value)}
          >
            <option value="">All libraries</option>
            {libraries.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="material">Material</label>
          <select
            id="material"
            value={filters.materialId}
            onChange={(e) => setFilter('materialId', e.target.value)}
          >
            <option value="">All</option>
            {materials.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="subject">Subject</label>
          <select
            id="subject"
            value={filters.subjectId}
            onChange={(e) => setFilter('subjectId', e.target.value)}
          >
            <option value="">All</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              setFilters({ libraryId: defaultLibraryId, materialId: '', subjectId: '' })
              setSearchInput('')
              setPage(0)
            }}
          >
            Reset
          </button>
        </div>
      </div>

      {loading && <LoadingPanel label="Searching catalog..." />}
      {error && (
        <>
          <ErrorPanel title="Catalog query failed" message={error} />
          <div className="form-actions" style={{ marginTop: '0.75rem' }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setError(null)
                setRetryTick((t) => t + 1)
              }}
            >
              Retry
            </button>
          </div>
        </>
      )}

      {!loading && !error && (
        <>
          <div className="catalog-summary">
            <p className="muted">
              {count === 0
                ? 'No items match the current filters.'
                : `Showing ${rangeStart}-${rangeEnd} of ${count.toLocaleString()} item${count === 1 ? '' : 's'}`}
            </p>
            <div className="page-size-control">
              <label htmlFor="page-size">Rows per page</label>
              <select
                id="page-size"
                value={pageSize}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
              >
                {PAGE_SIZE_OPTIONS.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </div>
          </div>

          {items.length > 0 && (
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Author</th>
                    <th>Library</th>
                    <th>Material</th>
                    <th>Subject</th>
                    <th>Available</th>
                    {onItemAction && <th>Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const ci = row.catalog_item
                    const avail = availableCopies(row.copies)
                    return (
                      <tr key={row.id}>
                        <td>
                          <strong>{ci.title}</strong>
                          {ci.isbn && <div className="muted" style={{ fontSize: '0.8rem' }}>ISBN {ci.isbn}</div>}
                        </td>
                        <td>{ci.author ?? '—'}</td>
                        <td>{row.library?.name ?? '—'}</td>
                        <td>{ci.material?.name ?? '—'}</td>
                        <td>{ci.subject?.name ?? '—'}</td>
                        <td>
                          <span className={`badge ${avail > 0 ? 'badge--green' : 'badge--gray'}`}>
                            {avail}/{row.copies?.length ?? 0}
                          </span>
                        </td>
                        {onItemAction && <td>{onItemAction(row)}</td>}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {totalPages > 1 && (
            <nav className="pagination" aria-label="Catalog pages">
              <button
                type="button"
                className="btn btn--small btn--secondary"
                onClick={() => setPage(0)}
                disabled={page === 0}
                aria-label="First page"
              >
                « First
              </button>
              <button
                type="button"
                className="btn btn--small btn--secondary"
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                aria-label="Previous page"
              >
                ‹ Prev
              </button>
              {pageWindow.map((entry, idx) =>
                entry === '...' ? (
                  <span key={`gap-${idx}`} className="pagination__gap" aria-hidden="true">…</span>
                ) : (
                  <button
                    key={entry}
                    type="button"
                    className={`btn btn--small ${entry === page ? '' : 'btn--secondary'} pagination__page`}
                    onClick={() => setPage(entry)}
                    aria-current={entry === page ? 'page' : undefined}
                    aria-label={`Page ${entry + 1}`}
                  >
                    {entry + 1}
                  </button>
                ),
              )}
              <button
                type="button"
                className="btn btn--small btn--secondary"
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page + 1 >= totalPages}
                aria-label="Next page"
              >
                Next ›
              </button>
              <button
                type="button"
                className="btn btn--small btn--secondary"
                onClick={() => setPage(totalPages - 1)}
                disabled={page + 1 >= totalPages}
                aria-label="Last page"
              >
                Last »
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  )
}
