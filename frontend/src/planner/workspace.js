const plannerApi = (import.meta.env.VITE_API_URL ?? '') + '/api/planner'
const shoppingStorageKey = 'mealplanner:shopping:v1:' + plannerApi
const workspaceCache = 'mealplanner-workspace-v1'
const workspaceKey = '/.mealplanner/workspace?api=' + encodeURIComponent(plannerApi)
let pendingCacheWrite = Promise.resolve()

export function makeId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function request(options) {
  const response = await fetch(plannerApi + '/workspace', { cache: 'no-store', ...options })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw Object.assign(new Error(body.message || `HTTP ${response.status}`), {status:response.status})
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

function changed(before, after) {
  return [...after].filter(([key, value]) => JSON.stringify(before.get(key)) !== JSON.stringify(value))
}

function difference(before, after) {
  const deletedRecipes = new Set([...before.recipes.keys()].filter(id => !after.recipes.has(id)))
  // The server clears linked meals and unlinks grocery items when it deletes a recipe.
  const oldGroceries = deletedRecipes.size === 0 ? before.groceries : new Map([...before.groceries].map(([id,grocery]) => [
    id, deletedRecipes.has(grocery.item.recipeId) ? {...grocery,item:{...grocery.item,recipeId:undefined}} : grocery,
  ]))
  return {
    recipes: changed(before.recipes, after.recipes).map(([id, recipe]) => ({...recipe,create:!before.recipes.has(id)})),
    deletedRecipes: [...deletedRecipes],
    meals: changed(before.meals, after.meals).map(([, meal]) => meal).concat(
      [...before.meals].filter(([key, {meal}]) => !after.meals.has(key) && !deletedRecipes.has(meal.recipeId))
        .map(([, {date,type}]) => ({date,type,meal:null})),
    ),
    groceries: changed(oldGroceries, after.groceries).map(([, item]) => item).concat(
      [...before.groceries].filter(([key]) => !after.groceries.has(key)).map(([, {id,week}]) => ({id,week,item:null})),
    ),
    preferences: changed(before.preferences, after.preferences).map(([key,value]) => ({key,value})),
  }
}

export function createSync(initial, snapshot, onStatus, signal) {
  void saveOfflineCopy(initial)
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
      await saveOfflineCopy(committed)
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
