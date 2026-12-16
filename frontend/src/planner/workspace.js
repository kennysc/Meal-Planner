const plannerApi = (import.meta.env.VITE_API_URL ?? '') + '/api/planner'
const shoppingStorageKey = 'mealplanner:shopping:v1:' + plannerApi
const workspaceCache = 'mealplanner-workspace-v1'
const workspaceKey = '/.mealplanner/workspace?api=' + encodeURIComponent(plannerApi)
let pendingCacheWrite = Promise.resolve()
let database

function queueStore(mode,run) {
  database ??= new Promise((resolve,reject) => {
    const request = indexedDB.open('mealplanner-outbox:' + plannerApi,1)
    request.onupgradeneeded = () => request.result.createObjectStore('changes',{keyPath:'id',autoIncrement:true})
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return database.then(db => new Promise((resolve,reject) => {
    const transaction = db.transaction('changes',mode)
    const request = run(transaction.objectStore('changes'))
    transaction.oncomplete = () => resolve(request?.result)
    transaction.onabort = () => reject(transaction.error)
  }))
}

const memoryQueue = new Map()
let nextMemoryId = 0

export async function readQueuedChanges() {
  const durable = await queueStore('readonly',store => store.getAll()).catch(() => [])
  return [...durable,...memoryQueue.values()]
}

async function queueChange(patch,baseline) {
  try {
    await queueStore('readwrite',store => store.add({patch,baseline}))
    return true
  } catch {
    const id = 'memory-' + nextMemoryId++
    memoryQueue.set(id,{id,patch,baseline})
    return false
  }
}

async function clearQueuedChanges(entries) {
  const durable = entries.filter(({id}) => typeof id === 'number')
  if (durable.length) await queueStore('readwrite',store => durable.forEach(({id}) => store.delete(id)))
  for (const {id} of entries) memoryQueue.delete(id)
}

export function makeId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function request(options) {
  const response = await fetch(plannerApi + '/workspace', { cache: 'no-store', ...options })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw Object.assign(new Error(body.message || `HTTP ${response.status}`), {status:response.status,code:body.code})
  }
  return response
}

export async function loadWorkspace(signal) {
  return (await request({ signal })).json()
}

export async function readOfflineCopy() {
  let shopping
  let workspace
  try {
    shopping = JSON.parse(localStorage.getItem(shoppingStorageKey) ?? 'null')
  } catch { /* Storage can be unavailable. */ }
  try {
    const cache = await caches.open(workspaceCache)
    workspace = await (await cache.match(workspaceKey))?.json()
  } catch { /* Fall back to the smaller shopping copy. */ }
  const valid = copy => Number.isFinite(copy?.savedAt) && copy.data?.preferences &&
    [copy.data.recipes,copy.data.meals,copy.data.groceries].every(Array.isArray)
  if (!valid(shopping)) shopping = null
  if (!valid(workspace)) workspace = null
  return workspace && (!shopping || workspace.savedAt >= shopping.savedAt) ? workspace : shopping ?? null
}

function saveOfflineCopy({recipes,meals,groceries,preferences}) {
  const savedAt = Date.now()
  const shopping = {recipes:[],meals:[],groceries:[...groceries.values()],
    preferences:Object.fromEntries([...preferences].filter(([key]) => key === 'settings' || key === 'sections' || key.startsWith('order:')))}
  try {
    localStorage.setItem(shoppingStorageKey,JSON.stringify({savedAt,data:shopping,shoppingOnly:true}))
  } catch { /* Keep the previous copy if the device cannot store this one. */ }

  pendingCacheWrite = pendingCacheWrite.then(async () => {
    const cache = await caches.open(workspaceCache)
    const data = {...shopping,recipes:[...recipes.values()],meals:[...meals.values()],preferences:Object.fromEntries(preferences)}
    await cache.put(workspaceKey,new Response(JSON.stringify({savedAt,data}),{headers:{'Content-Type':'application/json'}}))
  }).catch(() => { /* The shopping copy is still available when storage is limited. */ })
  return pendingCacheWrite
}

export function workspaceData({recipes,meals,groceries,preferences}) {
  return {recipes:[...recipes.values()],meals:[...meals.values()],groceries:[...groceries.values()],preferences:Object.fromEntries(preferences)}
}

export function applyChanges(base,patches) {
  const next = Object.fromEntries(Object.entries(base).map(([key,entries]) => [key,new Map(entries)]))
  for (const patch of patches) {
    for (const entry of patch.recipes) {
      const recipe = {...entry}
      delete recipe.create
      next.recipes.set(recipe.id,recipe)
    }
    for (const entry of patch.meals) {
      const key = entry.date + ':' + entry.type
      if (!entry.meal) next.meals.delete(key)
      else if (!entry.meal.recipeId || next.recipes.has(entry.meal.recipeId)) next.meals.set(key,entry)
    }
    for (const {id,week,item,create} of patch.groceries) {
      const existing = next.groceries.get(id)
      if (!item) next.groceries.delete(id)
      else if (create || existing) next.groceries.set(id,{id,week,item:{...existing?.item,...item}})
    }
    for (const {id,done} of patch.groceryChecks) {
      const existing = next.groceries.get(id)
      if (existing) next.groceries.set(id,{...existing,item:{...existing.item,done}})
    }
    for (const {key,value} of patch.preferences) {
      next.preferences.set(key,key === 'settings' ? {...next.preferences.get(key),...value} : value)
    }
    for (const id of patch.deletedRecipes) {
      next.recipes.delete(id)
      for (const [key,entry] of next.meals) if (entry.meal.recipeId === id) next.meals.delete(key)
      for (const [key,grocery] of next.groceries) {
        if (grocery.item.recipeId === id) next.groceries.set(key,{...grocery,item:{...grocery.item,recipeId:undefined}})
      }
    }
  }
  return next
}

function changed(before, after) {
  return [...after].filter(([key, value]) => serialize(before.get(key)) !== serialize(value))
}

function difference(before, after) {
  const deletedRecipes = new Set([...before.recipes.keys()].filter(id => !after.recipes.has(id)))
  // The server clears linked meals and unlinks grocery items when it deletes a recipe.
  const oldGroceries = deletedRecipes.size === 0 ? before.groceries : new Map([...before.groceries].map(([id,grocery]) => [
    id, deletedRecipes.has(grocery.item.recipeId) ? {...grocery,item:{...grocery.item,recipeId:undefined}} : grocery,
  ]))
  const groceries = []
  const groceryChecks = []
  for (const [id,grocery] of changed(oldGroceries,after.groceries)) {
    const previous = oldGroceries.get(id)
    if (!previous) {
      groceries.push({...grocery,create:true})
      continue
    }
    const {done} = grocery.item
    if (done !== previous.item.done) groceryChecks.push({id,done})
    const item = Object.fromEntries(['name','quantity','aisle'].filter(key => grocery.item[key] !== previous.item[key])
      .map(key => [key,grocery.item[key]]))
    if (Object.keys(item).length) {
      groceries.push({...grocery,item,create:false})
    }
  }
  return {
    recipes: changed(before.recipes, after.recipes).map(([id, recipe]) => ({...recipe,create:!before.recipes.has(id)})),
    deletedRecipes: [...deletedRecipes],
    meals: changed(before.meals, after.meals).map(([, meal]) => meal).concat(
      [...before.meals].filter(([key, {meal}]) => !after.meals.has(key) && !deletedRecipes.has(meal.recipeId))
        .map(([, {date,type}]) => ({date,type,meal:null})),
    ),
    groceries: groceries.concat(
      [...before.groceries].filter(([key]) => !after.groceries.has(key)).map(([, {id,week}]) => ({id,week,item:null})),
    ),
    groceryChecks,
    preferences: changed(before.preferences, after.preferences).map(([key,value]) => {
      if (key !== 'settings') return {key,value}
      const previous = before.preferences.get(key) ?? {}
      return {key,value:Object.fromEntries(Object.entries(value).filter(([field,setting]) => setting !== previous[field]))}
    }),
  }
}

const patchLimits = {recipes:100,meals:100,groceries:500,groceryChecks:500,preferences:1000,deletedRecipes:100}
const emptyPatch = () => Object.fromEntries(Object.keys(patchLimits).map(key => [key,[]]))

const mealKey = entry => entry.date + ':' + entry.type

function serverSnapshot(data) {
  return {
    recipes:new Map(data.recipes.map(entry => [entry.id,entry])),
    meals:new Map(data.meals.map(entry => [mealKey(entry),entry])),
    groceries:new Map(data.groceries.map(entry => [entry.id,entry])),
    preferences:new Map(Object.entries(data.preferences)),
  }
}

function operation(group,entry) {
  if (group === 'deletedRecipes') return ['recipes',entry]
  if (group === 'meals') return [group,mealKey(entry)]
  if (group === 'preferences') return [group,entry.key]
  return [group,entry.id]
}

function comparable(snapshot,group,key) {
  if (group === 'meals') {
    const meal = snapshot.meals.get(key)?.meal
    if (!meal) return null
    const recipe = snapshot.recipes.get(meal.recipeId)
    return {kind:meal.kind ?? 'RECIPE',recipeId:meal.recipeId ?? null,name:meal.name || recipe?.name || '',
      note:meal.note ?? '',leftover:meal.leftover ?? false,url:meal.url || recipe?.url || '',status:meal.status ?? 'PLANNED'}
  }
  if (group === 'groceries' || group === 'groceryChecks') {
    const item = snapshot.groceries.get(key)?.item
    if (!item) return null
    if (group === 'groceryChecks') return item.done
    return {name:item.name,quantity:item.quantity,aisle:item.aisle}
  }
  return snapshot[group].get(key) ?? null
}

const serialize = value => JSON.stringify(value,(_key,entry) =>
  entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a],[b]) => a.localeCompare(b))) : entry)

function patchBaseline(patch,snapshot) {
  const baseline = {}
  for (const [group,entries] of Object.entries(patch)) for (const entry of entries) {
    const [kind,key] = operation(group,entry)
    baseline[kind + ':' + key] = serialize(comparable(snapshot,kind,key))
  }
  return baseline
}

function reconcile(remote,entries,resolution) {
  const desired = applyChanges(remote,entries.map(entry => entry.patch))
  const patch = difference(remote,desired)
  const baseline = Object.assign({},...entries.slice().reverse().map(entry => entry.baseline))
  const conflicts = []
  let unresolved = false
  for (const [group,items] of Object.entries(patch)) {
    patch[group] = items.flatMap(entry => {
      const [kind,key] = operation(group,entry)
      const identity = kind + ':' + key
      let current = comparable(remote,kind,key)
      let local = comparable(desired,kind,key)
      let before = baseline[identity]
      let fields
      const properties = kind === 'groceries' && entry.create === false ? 'item' :
        kind === 'preferences' && key === 'settings' ? 'value' : null
      if (properties && before !== undefined && current) {
        const expected = JSON.parse(before) ?? {}
        fields = Object.keys(entry[properties]).filter(field => current[field] !== undefined && current[field] !== expected[field])
        const selectFields = value => Object.fromEntries(fields.map(field => [field,value[field]]))
        before = serialize(selectFields(expected))
        current = selectFields(current)
        local = selectFields(local)
      }
      if (before === undefined || before === serialize(current) || (kind === 'preferences' && current === null)) return [entry]
      if (serialize(local) === serialize(current)) return []
      const stamp = serialize([identity,current,local])
      const name = kind === 'recipes' ? (remote.recipes.get(key) ?? desired.recipes.get(key))?.name :
        kind === 'groceries' || kind === 'groceryChecks' ? (remote.groceries.get(key) ?? desired.groceries.get(key))?.item.name : key
      conflicts.push({kind,name,stamp,current,local})
      if (resolution?.stamps.has(stamp)) {
        if (resolution.keepLocal) return [entry]
        if (!fields) return []
        const values = Object.fromEntries(Object.entries(entry[properties]).filter(([field]) => !fields.includes(field)))
        return Object.keys(values).length ? [{...entry,[properties]:values}] : []
      }
      unresolved = true
      return [entry]
    })
  }
  return {patch,conflicts:unresolved ? conflicts : []}
}
function* batches(patch) {
  const encoder = new TextEncoder()
  let batch = emptyPatch()
  let size = 0
  for (const [key,limit] of Object.entries(patchLimits)) {
    for (const entry of patch[key]) {
      const bytes = encoder.encode(JSON.stringify(entry)).length + 1
      if (size && (batch[key].length === limit || size + bytes > 480_000)) {
        yield batch
        batch = emptyPatch()
        size = 0
      }
      batch[key].push(entry)
      size += bytes
    }
  }
  if (size) yield batch
}

export function createSync(initial, snapshot, onStatus, signal, offline = false) {
  if (!offline) void saveOfflineCopy(initial)
  let captured = snapshot()
  let writes = Promise.resolve()
  let generation = 0
  let saving = false
  let waiting = offline
  let refreshing = false
  let refreshWhenSynced = offline
  let pendingResolution
  let retryRequested = false
  let retryTimer
  let timer

  async function flush(retry = false) {
    if (signal.aborted) return
    if (saving) {
      retryRequested ||= retry
      return
    }
    const resolution = pendingResolution
    saving = true
    clearTimeout(timer)
    clearTimeout(retryTimer)
    const startedAt = generation
    try {
      await writes
      const entries = await readQueuedChanges()
      if (!entries.length && !waiting && !retry) return
      onStatus('saving')
      const network = () => AbortSignal.any([signal,AbortSignal.timeout(8000)])
      const data = await loadWorkspace(network())
      let committed = serverSnapshot(data)
      let revision = data.revision
      const {patch,conflicts} = reconcile(committed,entries,resolution)
      if (conflicts.length) {
        waiting = true
        refreshWhenSynced = true
        onStatus('conflict',conflicts)
        return
      }
      for (const batch of batches(patch)) {
        const response = await request({method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({...batch,revision}),signal:network()})
        revision = response.headers.get('X-Workspace-Revision') ?? undefined
        committed = applyChanges(committed,[batch])
      }
      await saveOfflineCopy(committed)
      if (entries.length) await clearQueuedChanges(entries)
      if (pendingResolution === resolution) pendingResolution = null
      waiting = false
      refreshWhenSynced ||= Boolean(resolution)
      if (refreshWhenSynced && generation === startedAt) {
        refreshing = true
        onStatus('saved',workspaceData(committed))
        captured = snapshot()
        refreshing = false
        refreshWhenSynced = false
      } else onStatus('saved')
    } catch (error) {
      if (!signal.aborted) {
        waiting = true
        refreshWhenSynced = true
        const unavailable = !error.status || error.status >= 500 || error.status === 408
        if (error.code === 'workspace-changed') {
          retryTimer = setTimeout(() => void flush(true),300)
        } else {
          onStatus(unavailable ? 'offline' : 'error',error.message)
          if (unavailable) retryTimer = setTimeout(() => void flush(true),12_000)
        }
      }
    } finally {
      saving = false
      if (retryRequested) {
        retryRequested = false
        void flush(true)
      } else if (!waiting && generation !== startedAt) schedule(true)
    }
  }

  function schedule(force = false) {
    if (signal.aborted || refreshing) return
    const next = snapshot()
    const patch = difference(captured,next)
    const changed = Object.values(patch).some(entries => entries.length)
    if (changed) {
      const baseline = patchBaseline(patch,captured)
      captured = next
      generation++
      writes = writes.then(async () => {
        if (!await queueChange(patch,baseline)) onStatus('storage')
      })
    }
    if (saving || (!changed && !force)) return
    clearTimeout(timer)
    timer = setTimeout(() => void flush(force && refreshWhenSynced),40)
  }

  if (offline) retryTimer = setTimeout(() => void flush(true),12_000)
  else schedule(true)
  signal.addEventListener('abort', () => { clearTimeout(timer); clearTimeout(retryTimer) }, {once:true})
  return {
    schedule,
    retry() { return flush(true) },
    resolve(conflicts,keepLocal) {
      pendingResolution = {keepLocal,stamps:new Set(conflicts.map(({stamp}) => stamp))}
      return flush(true)
    },
  }
}
