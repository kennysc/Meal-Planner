const plannerApi = (import.meta.env.VITE_API_URL ?? '') + '/api/planner'

export function makeId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function request(options, path = '/workspace') {
  const response = await fetch(plannerApi + path, { cache: 'no-store', ...options })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const code = body.code ?? (path === '/recipe-import' && response.status === 504 ? 'timeout' : undefined)
    throw Object.assign(new Error(body.message || `HTTP ${response.status}`), { code })
  }
  return response
}

export async function loadWorkspace(signal) {
  return (await request({ signal })).json()
}

const maxPhotoBytes = 2 * 1024 * 1024

async function shrinkRecipePhoto(file, signal) {
  if (file.size <= maxPhotoBytes) return file

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = objectUrl
    try {
      await image.decode()
    } catch {
      return file
    }
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) return file

    let scale = Math.min(1, 3000 / Math.max(image.naturalWidth, image.naturalHeight))
    let smallest = file
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted()
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const resized = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86))
      if (!resized) break
      if (resized.size < smallest.size) smallest = resized
      if (smallest.size <= maxPhotoBytes) break
      scale *= 0.8
    }
    return smallest
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function prepareRecipePhotos(files, signal) {
  const images = []
  let total = 0
  for (const file of files) {
    signal.throwIfAborted()
    const photo = await shrinkRecipePhoto(file, signal)
    signal.throwIfAborted()
    total += photo.size
    if (total > 6 * maxPhotoBytes) {
      throw Object.assign(new Error('Photos exceed the upload limit'), { code: 'photos-too-large' })
    }
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(photo)
    })
    const extension = file.name.split('.').at(-1).toLowerCase()
    const mimeType = photo.type.startsWith('image/') ? photo.type :
      {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',heic:'image/heic',heif:'image/heif'}[extension]
    images.push({mimeType,data})
  }
  return images
}

export async function importRecipe(url, files, signal) {
  const body = url ? {kind:'url',url} : {kind:'photos',images:await prepareRecipePhotos(files,signal)}
  return (await request({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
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
