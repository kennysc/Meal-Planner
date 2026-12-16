const plannerApi = (import.meta.env.VITE_API_URL ?? '') + '/api/planner'

export function makeId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function request(options, path = '/workspace') {
  const response = await fetch(plannerApi + path, { cache: 'no-store', ...options })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw Object.assign(new Error(body.message || `HTTP ${response.status}`), { code: body.code })
  }
  return response
}

export async function loadWorkspace(signal) {
  return (await request({ signal })).json()
}

export async function importRecipe(url, files, signal) {
  const images = !url && await Promise.all(files.map(async file => {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file)
    })
    const extension = file.name.split('.').at(-1).toLowerCase()
    const mimeType = file.type.startsWith('image/') ? file.type :
      {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',heic:'image/heic',heif:'image/heif'}[extension]
    return {mimeType,data}
  }))
  return (await request({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(url ? {kind:'url',url} : {kind:'photos',images}),
    signal,
  }, '/recipe-import')).json()
}

function changed(before, after) {
  return [...after].filter(([key, value]) => JSON.stringify(before.get(key)) !== JSON.stringify(value))
}

function difference(before, after) {
  return {
    recipes: changed(before.recipes, after.recipes).map(([, recipe]) => recipe),
    meals: changed(before.meals, after.meals).map(([, meal]) => meal).concat(
      [...before.meals].filter(([key]) => !after.meals.has(key)).map(([, {date,type}]) => ({date,type,meal:null})),
    ),
    groceries: changed(before.groceries, after.groceries).map(([, item]) => item).concat(
      [...before.groceries].filter(([key]) => !after.groceries.has(key)).map(([, {id,week}]) => ({id,week,item:null})),
    ),
    preferences: changed(before.preferences, after.preferences).map(([key,value]) => ({key,value})),
  }
}

export function createSync(initial, snapshot, onStatus, signal) {
  let committed = initial
  let saving = false
  let failed = false
  let timer

  async function flush() {
    if (signal.aborted || saving) return
    const next = snapshot()
    const patch = difference(committed, next)
    if (!Object.values(patch).some(entries => entries.length)) return
    saving = true
    onStatus('saving')
    try {
      await request({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch), signal })
      committed = next
      failed = false
      onStatus('saved')
    } catch (error) {
      if (!signal.aborted) {
        failed = true
        onStatus('error', error.message)
      }
    } finally {
      saving = false
    }
    if (!failed) schedule()
  }

  function schedule() {
    if (signal.aborted || failed || saving) return
    clearTimeout(timer)
    timer = setTimeout(() => void flush(), 40)
  }

  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  return { schedule, retry() { failed = false; return flush() } }
}
