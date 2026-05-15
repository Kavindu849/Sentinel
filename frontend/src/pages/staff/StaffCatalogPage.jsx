import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { ROLES } from '../../lib/constants.js'
import { statusBadgeClass, statusLabel } from '../../lib/statusBadge.js'

export function StaffCatalogPage() {
  const { profile } = useAuth()
  const isSysAdmin = profile?.role === ROLES.SYSTEM_ADMIN
  const [activeLibraryId, setActiveLibraryId] = useState(profile?.library_id ?? '')
  const [libraries, setLibraries] = useState([])
  const [items, setItems] = useState([])
  const [materials, setMaterials] = useState([])
  const [subjects, setSubjects] = useState([])
  const [shelves, setShelves] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(null) // library_item with copies
  const [showAdd, setShowAdd] = useState(false)
  const [showShelves, setShowShelves] = useState(false)

  const reload = async (libraryId = activeLibraryId) => {
    // System admins arrive with no library selected (they're not bound to
    // one). Without resetting `loading` here, the spinner stayed on forever
    // until they picked a library — the page looked broken on mount.
    if (!libraryId) {
      // Still pull the libraries list so the sysadmin's library picker has
      // options. Anything else (materials/subjects/items) needs a library
      // scope, so we defer those until one is chosen.
      if (isSysAdmin) {
        const { data: libs } = await supabase.from('libraries').select('id, name').order('name')
        setLibraries(libs ?? [])
      }
      setItems([])
      setShelves([])
      setLoading(false)
      return
    }
    setLoading(true)
    const [libs, mat, sub, sh, li] = await Promise.all([
      supabase.from('libraries').select('id, name').order('name'),
      supabase.from('materials').select('id, name').order('name'),
      supabase.from('subjects').select('id, name').order('name'),
      supabase.from('shelf_locations').select('id, code, description').eq('library_id', libraryId).order('code'),
      supabase
        .from('library_items')
        .select(
          `id, notes, shelf_location_id,
           catalog_item:catalog_items(id, title, author, isbn, language, publication_year, material:materials(name), subject:subjects(name)),
           shelf_location:shelf_locations(code),
           copies(id, barcode, status)`,
        )
        .eq('library_id', libraryId)
        .order('id', { ascending: false }),
    ])
    setLibraries(libs.data ?? [])
    setMaterials(mat.data ?? [])
    setSubjects(sub.data ?? [])
    setShelves(sh.data ?? [])
    if (li.error) setError(li.error.message)
    else setItems(li.data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [activeLibraryId])

  if (!profile) return null

  return (
    <>
      <h1>Catalog management</h1>
      <p className="muted">
        Add titles to your library, manage copies, and define shelf locations.
      </p>

      {isSysAdmin && (
        <div className="field">
          <label htmlFor="lib">Library</label>
          <select id="lib" value={activeLibraryId} onChange={(e) => setActiveLibraryId(e.target.value)}>
            <option value="">Select a library</option>
            {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      )}

      {!activeLibraryId ? (
        <p className="muted">Select a library to manage.</p>
      ) : (
        <>
          <div className="flex gap-1 mb-2 flex-wrap">
            <button className="btn" onClick={() => setShowAdd(true)}>Add title to library</button>
            <button className="btn btn--secondary" onClick={() => setShowShelves(true)}>Manage shelves</button>
          </div>

          {loading && <LoadingPanel />}
          {error && <ErrorPanel message={error} />}

          {!loading && !error && (
            <div className="table-wrapper">
              <table className="table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Author</th>
                    <th>Material</th>
                    <th>Shelf</th>
                    <th>Copies</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr key={row.id}>
                      <td><strong>{row.catalog_item?.title}</strong></td>
                      <td>{row.catalog_item?.author ?? '—'}</td>
                      <td>{row.catalog_item?.material?.name ?? '—'}</td>
                      <td>{row.shelf_location?.code ?? '—'}</td>
                      <td>
                        {(row.copies ?? []).length} ({(row.copies ?? []).filter((c) => c.status === 'available').length} avail)
                      </td>
                      <td>
                        <button className="btn btn--small btn--secondary" onClick={() => setEditing(row)}>Manage</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {showAdd && (
        <AddTitleModal
          libraryId={activeLibraryId}
          materials={materials}
          subjects={subjects}
          shelves={shelves}
          onClose={() => setShowAdd(false)}
          onSaved={() => { setShowAdd(false); reload() }}
        />
      )}

      {showShelves && (
        <ManageShelvesModal
          libraryId={activeLibraryId}
          shelves={shelves}
          onClose={() => { setShowShelves(false); reload() }}
        />
      )}

      {editing && (
        <ManageItemModal
          item={editing}
          shelves={shelves}
          onClose={() => { setEditing(null); reload() }}
        />
      )}
    </>
  )
}

function AddTitleModal({ libraryId, materials, subjects, shelves, onClose, onSaved }) {
  const { register, handleSubmit, formState: { isSubmitting } } = useForm()
  const [error, setError] = useState(null)

  const onSubmit = async (form) => {
    setError(null)
    // Reuse existing catalog_item by ISBN if it exists.
    let catalogItemId = null
    if (form.isbn) {
      const { data: existing } = await supabase
        .from('catalog_items')
        .select('id')
        .eq('isbn', form.isbn)
        .maybeSingle()
      if (existing) catalogItemId = existing.id
    }

    if (!catalogItemId) {
      const { data: ci, error: ciErr } = await supabase
        .from('catalog_items')
        .insert({
          title: form.title,
          author: form.author || null,
          isbn: form.isbn || null,
          language: form.language || null,
          publication_year: form.publication_year ? Number(form.publication_year) : null,
          material_id: form.material_id || null,
          subject_id: form.subject_id || null,
        })
        .select('id')
        .single()
      if (ciErr) { setError(ciErr.message); return }
      catalogItemId = ci.id
    }

    const { data: li, error: liErr } = await supabase
      .from('library_items')
      .insert({
        library_id: libraryId,
        catalog_item_id: catalogItemId,
        shelf_location_id: form.shelf_location_id || null,
        notes: form.notes || null,
      })
      .select('id')
      .single()
    if (liErr) { setError(liErr.message); return }

    const count = Math.max(1, Math.min(50, Number(form.copies) || 1))
    const copyRows = Array.from({ length: count }, (_, i) => ({
      library_item_id: li.id,
      barcode: form.barcode_prefix ? `${form.barcode_prefix}-${i + 1}` : null,
      status: 'available',
    }))
    const { error: cErr } = await supabase.from('copies').insert(copyRows)
    if (cErr) { setError(cErr.message); return }
    onSaved()
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: '2rem auto' }}>
        <h2 className="card__title">Add title to library</h2>
        {error && <ErrorPanel message={error} />}
        <form onSubmit={handleSubmit(onSubmit)}>
          <div className="form-grid form-grid--2">
            <div className="field">
              <label>Title</label>
              <input {...register('title', { required: true })} />
            </div>
            <div className="field">
              <label>Author</label>
              <input {...register('author')} />
            </div>
            <div className="field">
              <label>ISBN</label>
              <input {...register('isbn')} />
            </div>
            <div className="field">
              <label>Language</label>
              <input {...register('language')} placeholder="en, si, ta" />
            </div>
            <div className="field">
              <label>Publication year</label>
              <input type="number" {...register('publication_year')} />
            </div>
            <div className="field">
              <label>Material</label>
              <select {...register('material_id')}>
                <option value="">—</option>
                {materials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Subject</label>
              <select {...register('subject_id')}>
                <option value="">—</option>
                {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Shelf location</label>
              <select {...register('shelf_location_id')}>
                <option value="">—</option>
                {shelves.map((s) => <option key={s.id} value={s.id}>{s.code} {s.description ? `(${s.description})` : ''}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Number of copies</label>
              <input type="number" min="1" defaultValue="1" {...register('copies', { valueAsNumber: true })} />
            </div>
            <div className="field">
              <label>Barcode prefix (optional)</label>
              <input {...register('barcode_prefix')} placeholder="e.g. CMB-2025" />
            </div>
          </div>
          <div className="field">
            <label>Notes</label>
            <textarea rows={2} {...register('notes')} />
          </div>
          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>Save</button>
            <button type="button" className="btn btn--secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ManageItemModal({ item, shelves, onClose }) {
  const [copies, setCopies] = useState(item.copies ?? [])
  const [shelfId, setShelfId] = useState(item.shelf_location_id ?? '')
  const [error, setError] = useState(null)

  const refreshCopies = async () => {
    const { data } = await supabase.from('copies').select('id, barcode, status').eq('library_item_id', item.id).order('id')
    setCopies(data ?? [])
  }

  const updateCopyStatus = async (id, status) => {
    const { error } = await supabase.from('copies').update({ status }).eq('id', id)
    if (error) setError(error.message)
    else refreshCopies()
  }

  const addCopy = async () => {
    const { error } = await supabase.from('copies').insert({ library_item_id: item.id, status: 'available' })
    if (error) setError(error.message)
    else refreshCopies()
  }

  const removeCopy = async (id) => {
    if (!window.confirm('Remove this copy permanently? Use "Withdrawn" status instead if you want to keep history.')) return
    const { error } = await supabase.from('copies').delete().eq('id', id)
    if (error) setError(error.message)
    else refreshCopies()
  }

  const updateShelf = async () => {
    const { error } = await supabase.from('library_items').update({ shelf_location_id: shelfId || null }).eq('id', item.id)
    if (error) setError(error.message)
    else setError(null)
  }

  const deleteItem = async () => {
    // The copies table FKs library_item_id, so deleting a library_item with
    // copies still attached fails with a constraint violation. Inspect the
    // current copy list first and refuse with a clear message instead of
    // letting the raw "violates foreign key constraint copies_…" surface.
    if (copies.length > 0) {
      setError(
        `Cannot delete: this title still has ${copies.length} cop${copies.length === 1 ? 'y' : 'ies'} attached. ` +
        'Mark them as withdrawn or remove them first.',
      )
      return
    }
    if (!window.confirm(
      `Remove "${item.catalog_item?.title ?? 'this title'}" from the library?\n\n` +
      'The catalog record itself will be kept (other libraries may use it), only your library\'s copy of the listing is removed.',
    )) return
    const { error } = await supabase.from('library_items').delete().eq('id', item.id)
    if (error) setError(error.message)
    else onClose()
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: '2rem auto' }}>
        <h2 className="card__title">{item.catalog_item?.title}</h2>
        <p className="muted">{item.catalog_item?.author ?? '—'}</p>
        {error && <ErrorPanel message={error} />}

        <div className="field">
          <label>Shelf location</label>
          <div className="flex gap-1">
            <select value={shelfId} onChange={(e) => setShelfId(e.target.value)}>
              <option value="">—</option>
              {shelves.map((s) => <option key={s.id} value={s.id}>{s.code} {s.description ? `(${s.description})` : ''}</option>)}
            </select>
            <button className="btn btn--secondary" onClick={updateShelf}>Save shelf</button>
          </div>
        </div>

        <div className="flex gap-1 mb-2">
          <button className="btn" onClick={addCopy}>Add copy</button>
          <button className="btn btn--danger" onClick={deleteItem}>Delete from library</button>
        </div>

        <div className="table-wrapper">
          <table className="table">
            <thead>
              <tr><th>Barcode</th><th>Status</th><th>Set status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {copies.map((c) => (
                <tr key={c.id}>
                  <td>{c.barcode ?? '(no barcode)'}</td>
                  <td><span className={statusBadgeClass(c.status)}>{statusLabel(c.status)}</span></td>
                  <td>
                    <select
                      value={c.status}
                      onChange={(e) => updateCopyStatus(c.id, e.target.value)}
                      disabled={c.status === 'borrowed' || c.status === 'reserved'}
                      title={
                        c.status === 'borrowed'
                          ? 'Status changes for an active loan must go through the Currently borrowed page.'
                          : c.status === 'reserved'
                            ? 'Reserved copies must be released through the borrow request workflow.'
                            : undefined
                      }
                    >
                      {['available','borrowed','reserved','lost','withdrawn'].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn btn--small btn--danger"
                      onClick={() => removeCopy(c.id)}
                      disabled={c.status === 'borrowed' || c.status === 'reserved'}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="form-actions">
          <button className="btn btn--secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}

function ManageShelvesModal({ libraryId, shelves, onClose }) {
  const [list, setList] = useState(shelves)
  const [code, setCode] = useState('')
  const [desc, setDesc] = useState('')
  const [error, setError] = useState(null)

  const refresh = async () => {
    const { data } = await supabase.from('shelf_locations').select('id, code, description').eq('library_id', libraryId).order('code')
    setList(data ?? [])
  }

  const add = async () => {
    if (!code) return
    const { error } = await supabase.from('shelf_locations').insert({ library_id: libraryId, code, description: desc || null })
    if (error) setError(error.message)
    else { setCode(''); setDesc(''); refresh() }
  }

  const remove = async (id) => {
    const { error } = await supabase.from('shelf_locations').delete().eq('id', id)
    if (error) setError(error.message)
    else refresh()
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 600, margin: '2rem auto' }}>
        <h2 className="card__title">Shelf locations</h2>
        {error && <ErrorPanel message={error} />}
        <div className="form-grid form-grid--2">
          <div className="field">
            <label>Code</label>
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. F-12" />
          </div>
          <div className="field">
            <label>Description</label>
            <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Fiction Aisle" />
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" onClick={add}>Add shelf</button>
        </div>
        <ul className="list-reset mt-2">
          {list.map((s) => (
            <li key={s.id} className="flex gap-1 mb-1" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <span><strong>{s.code}</strong> {s.description && <span className="muted">— {s.description}</span>}</span>
              <button className="btn btn--small btn--danger" onClick={() => remove(s.id)}>Remove</button>
            </li>
          ))}
        </ul>
        <div className="form-actions">
          <button className="btn btn--secondary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  )
}
