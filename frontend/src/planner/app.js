import { applyChanges, createSync, loadWorkspace, makeId, readOfflineCopy, readQueuedChanges, workspaceData } from './workspace.js'
import { recipePrompt, translate } from './i18n.js'

export function mountPlanner(root) {
  const layout = root.querySelector('.combined-layout')
  const app = root.querySelector('.combined-app')
  const status = root.querySelector('[data-sync-status]')
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
  const visualViewport = window.visualViewport
  const lifecycle = new AbortController()
  const listen = (target,event,callback,options = {}) => target.addEventListener(event,callback,{...options,signal:lifecycle.signal})
  let sync
  let offlineCopy
  let syncConflicts = []
  let loadingWorkspace = false
  const view = { value: 'today' }
  const days = ['Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi','Dimanche']
  const types = ['Déjeuner','Dîner','Souper']
  const mealTypeCodes = { Déjeuner:'BREAKFAST', Dîner:'DINNER', Souper:'SUPPER' }
  const recipes = []
  const emptyRecipe = name => ({id:makeId(),name,count:0,ago:'jamais',order:null,yield:'',tags:[],types:[],ingredients:[],markdown:'',notes:'',url:'',favorite:false,archived:false})
  const defaultRecipeTypes = ['Déjeuner','Dîner','Souper','Salade','Poisson','Poulet','Bœuf','Végétarien','Dessert']
  const recipeTypeOptions = [...defaultRecipeTypes]
  const dayMs = 86400000
  const isoOffset = value => Date.parse(value + 'T00:00:00Z') / dayMs
  const localDay = date => Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / dayMs
  const systemDate = new Date()
  let todayDate = localDay(systemDate)
  const weekStarts = {Samedi:6,Dimanche:0,Lundi:1}
  const mealsByDate = new Map()
  const defaultGrocerySections = ['Fruits et légumes','Poissonnerie','Viandes','Produits laitiers','Garde-manger','Autres']
  const grocerySections = [...defaultGrocerySections]
  const groceriesByWeek = new Map()
  const groceryPreferences = new Map()
  const groceryCatalog = new Map()
  const groceryOrderBySection = new Map()
  const ingredientIds = new Map()
  const defaultSettings = {weekStartDay:'Lundi',language:'Français (Canada)',theme:'Système',accent:'Vert forêt',customAccent:'#6750a4'}
  const state = {
    ...defaultSettings,
    week:todayDate - (systemDate.getDay() + 6) % 7, recipe:0, query:'', typeFilter:'Tous les types', sort:'Nom', tagFilter:'', ingredientFilter:'', ingredientMode:'Un des ingrédients',
    note:'', newItem:'', groceryQuantity:'', picked:new Set(), grocery:null, checkedGroceriesOpen:false, draftMarkdown:null, previewMarkdown:false, checkedSteps:new Map(),
  }
  const pageMemory = new Map()
  let activePage
  const cookingStorageKey = 'mealplanner:preparation'
  const editorDraftFields = ['creating','draftMarkdown','draftIngredients','ingredientOverrides','recipeName','recipeUrl','recipeNotes','recipeYield','recipeChips','addingRecipeTag','recipeTagInput','recipeTypeInput','previewMarkdown','markdownSelection','markdownOptionsOpen']
  const accentColors = {'Vert forêt':'#365e43',Bleu:'#4475aa',Terracotta:'#b55c43'}
  const symbols = {
    utensils:['restaurant','⋮'], 'calendar-days':['calendar_month','▦'],
    'book-open':['book_2','▤'], 'shopping-basket':['shopping_basket','▱'], settings:['settings','⚙'],
    plus:['add','+'], printer:['print','⎙'], save:['save','💾'], pencil:['edit','✎'], info:['info','ⓘ'], more:['more_horiz','⋯'],
    previous:['chevron_left','‹'], next:['chevron_right','›'], close:['close','×'], delete:['delete','⊖'],
    retry:['refresh','↻'], favorite:['star','★'], archive:['archive','↓'],
    bold:['format_bold','𝐁'], italic:['format_italic','𝑰'], heading:['format_size','T'], bullets:['format_list_bulleted','☷'], 'list-ordered':['format_list_numbered','≡'],
    'file-text':['code','‹›'], quote:['format_quote','❞'], link:['link','↗'], rule:['horizontal_rule','―'], preview:['visibility','◉'], ingredientList:['playlist_add','≡⁺'],
  }
  function escape(value) {
    const entities = { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }
    return String(value ?? '').replace(/[&<>"']/g, character => entities[character])
  }
  const esc = escape
  const locale = () => state.language === 'English (Canada)' ? 'en-CA' : 'fr-CA'
  const t = text => translate(text,locale())
  const ui = text => esc(t(text))
  const heading = text => '<h3>' + ui(text) + '</h3>'
  const icon = name => `<i class="combined-symbol" aria-hidden="true" data-symbol="${symbols[name][0]}" data-fallback="${esc(symbols[name][1])}"></i>`
  const button = (label, action, options = {}) => {
    const iconOnly = Boolean(options.icon || options.swatch)
    const content = options.swatch ? `<i class="combined-swatch" aria-hidden="true" style="--swatch:${options.swatch}"></i>` : options.icon ? icon(options.icon) : `<span>${options.literal ? esc(label) : ui(label)}</span>`
    const hint = options.hint ?? label
    return `<button type="button" class="cursor-interaction ${options.primary ? 'combined-primary' : ''} ${options.plain ? 'combined-plain' : ''} ${iconOnly ? 'combined-icon-button' : ''} ${options.extra || ''}" data-act="${esc(action)}" title="${ui(hint)}" data-tooltip="${ui(hint)}" ${iconOnly || options.hint ? `aria-label="${ui(hint)}"` : ''} ${options.pressed === undefined ? '' : 'aria-pressed="' + options.pressed + '"'} ${options.current ? 'aria-current="date"' : ''} ${options.popup ? 'aria-haspopup="dialog"' : ''} ${options.disabled ? 'disabled' : ''}>${content}${options.trailing ? `<small class="combined-meta">${esc(options.trailing)}</small>` : ''}</button>`
  }
  const tile = (label, action, primary, secondary, cover = false) => `<button type="button" class="cursor-interaction combined-tile-action ${cover ? 'combined-cover' : ''}" data-act="${esc(action)}" aria-label="${ui(label)}" title="${ui(label)}" data-tooltip="${ui(label)}"><span class="combined-fill"><strong>${esc(primary)}</strong>${secondary ? `<br><span class="combined-meta">${ui(secondary)}</span>` : ''}</span></button>`
  const go = (label,key,options) => button(label,'go:' + key,options)
  const row = (content, between = false) => `<div class="combined-row ${between ? 'combined-between' : ''}">${content}</div>`
  const stack = content => `<div class="combined-stack">${content}</div>`
  const box = (content, color = '') => `<section class="combined-box ${color}">${content}</section>`
  const split = (a,b) => `<div class="combined-split">${a}${b}</div>`
  const title = (label, note = '', { subtitle = '', context = '', save = '', add = '', literal = false } = {}) => `<div class="combined-title">
    <div class="combined-title-text"><h2>${literal ? esc(label) : ui(label)}</h2>${note ? `<p class="combined-meta">${esc(note)}</p>` : ''}${subtitle}</div>
    ${context || save || add ? `<div class="combined-page-actions">${context}${save ? `<span class="combined-action-slot" data-slot="save">${save}</span>` : ''}${add ? `<span class="combined-action-slot" data-slot="add">${add}</span>` : ''}</div>` : ''}
  </div>`
  const lines = content => `<div class="combined-lines">${content}</div>`
  const meta = value => `<p class="combined-meta">${ui(value)}</p>`
  const input = (label,key,value,placeholder = '') => `<label>${ui(label)}<input data-field="${key}" value="${esc(value)}" placeholder="${ui(placeholder)}"></label>`
  const dropdown = (label,key,options,value) => `<label>${ui(label)}<select data-field="${key}">${options.map(option => `<option value="${esc(option)}"${option === value ? ' selected' : ''}>${ui(option)}</option>`).join('')}</select></label>`
  const currentRecipe = () => recipes[state.recipe]
  const calendarDate = offset => new Date(offset * dayMs)
  const isoDay = offset => calendarDate(offset).toISOString().slice(0,10)
  const dateOfWeek = (index,week = state.week) => calendarDate(week + index)
  const dayName = (index,week = state.week) => t(days[(dateOfWeek(index,week).getUTCDay() + 6) % 7])
  const startOfWeek = (offset,weekday = weekStarts[state.weekStartDay]) => offset - (calendarDate(offset).getUTCDay() - weekday + 7) % 7
  const todayWeek = () => startOfWeek(todayDate)
  const isToday = day => state.week + day === todayDate
  const dateFormat = options => ({format: value => new Intl.DateTimeFormat(locale(),options).format(value)})
  const fmtDate = dateFormat({day:'numeric',month:'long',timeZone:'UTC'})
  const fmtMonth = dateFormat({month:'long',year:'numeric',timeZone:'UTC'})
  const fmtFullDate = dateFormat({day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
  const dayCaption = (index,week = state.week) => dayName(index,week) + ' ' + fmtDate.format(dateOfWeek(index,week))
  function range(week = state.week) {
    const first = dateOfWeek(0,week)
    const last = dateOfWeek(6,week)
    if (first.getUTCFullYear() !== last.getUTCFullYear()) return fmtFullDate.format(first) + ' – ' + fmtFullDate.format(last)
    if (first.getUTCMonth() !== last.getUTCMonth()) return fmtDate.format(first) + ' – ' + fmtFullDate.format(last)
    return first.getUTCDate() + '–' + last.getUTCDate() + ' ' + fmtMonth.format(last)
  }
  function weekButton(week,scope) {
    const label = t('Semaine du') + ' ' + fmtDate.format(calendarDate(week))
    return button(label,'week-date:' + scope,{literal:true,plain:true,popup:true,extra:'combined-week-trigger'})
  }

  function monthStart(offset,shift = 0) {
    const date = calendarDate(offset)
    date.setUTCDate(1)
    date.setUTCMonth(date.getUTCMonth() + shift)
    return (date.getTime() - calendarDate(0).getTime()) / dayMs
  }

  function weekPicker() {
    const picker = state.weekPicker
    if (!picker) return ''
    const scheduling = picker.scope === 'schedule'
    const week = scheduling ? state.mealPlan.week : state.week
    const first = picker.month
    const last = monthStart(first,1) - 1
    const offset = first - startOfWeek(first)
    const firstWeek = first - offset
    const labels = days.map((_,index) => `<small>${dayName(index,firstWeek).slice(0,3)}</small>`).join('')
    const rows = []
    for (let start = firstWeek; start <= last; start += 7) {
      const current = start === todayWeek()
      const planned = days.some((_,index) => Object.values(mealsByDate.get(start + index) ?? {}).some(name))
      const markers = [current && t('Semaine en cours'),planned && t('Repas planifiés')].filter(Boolean)
      const cells = days.map((_,index) => {
        const date = start + index
        if (date < first || date > last) return '<span aria-hidden="true"></span>'
        const selected = scheduling ? date === week + state.mealPlan.day : start === week
        const hint = [dayCaption(0,date),...markers].join(' · ')
        return button(calendarDate(date).getUTCDate(),'pick-week-date:' + date,{plain:true,pressed:selected,current:date === todayDate,hint})
      }).join('')
      rows.push(`<div class="combined-calendar-week ${current ? 'combined-calendar-current' : ''} ${planned ? 'combined-calendar-planned' : ''}">${cells}</div>`)
    }
    return `<dialog class="combined-ingredient-dialog" data-week-picker aria-label="${ui('Sélectionner une semaine')}">${stack(
      row(button('Fermer le calendrier','close-week-picker',{icon:'close',plain:true}) + heading('Calendrier')) +
      `<div class="combined-week-navigation">${button('Mois précédent','picker-month:-1',{icon:'previous',plain:true})}<p aria-live="polite">${esc(fmtMonth.format(calendarDate(first)))}</p>${button('Mois suivant','picker-month:1',{icon:'next',plain:true})}</div>` +
      `<div class="combined-calendar">${labels}${rows.join('')}</div>` +
      `<div class="combined-calendar-legend combined-meta"><span class="combined-calendar-current">${ui('Semaine en cours')}</span><span class="combined-calendar-planned">${ui('Repas planifiés')}</span></div>` +
      row(button('Revenir à cette semaine','week-current:' + picker.scope))
    )}</dialog>`
  }
  const name = meal => meal?.name || recipes[meal?.recipe]?.name || (meal?.kind === 'RESTAURANT' ? t('Restaurant') : '')
  function plan(week = state.week) {
    return Array.from({length:7},(_,index) => {
      const key = week + index
      if (!mealsByDate.has(key)) mealsByDate.set(key,{})
      return mealsByDate.get(key)
    })
  }

  function snapshot() {
    const savedRecipes = new Map(recipes.map(({id,name,url,notes,markdown,yield:portions,favorite,archived,types,tags,ingredients}) => [id,{
      id,name,url,notes,markdown,yield:portions,favorite,archived,types:[...types],tags:[...tags],
      ingredients:ingredients.map(([name,quantity,pantry,imported,group,preparation]) =>
        [name,quantity,Boolean(pantry),Boolean(imported),group ?? null,preparation ?? null]),
    }]))
    const meals = new Map()
    for (const [day,entries] of mealsByDate) for (const [type,entry] of Object.entries(entries)) {
      const date = isoDay(day)
      const meal = {kind:entry.kind,recipeId:recipes[entry.recipe]?.id,name:entry.name,note:entry.note,leftover:entry.leftover,url:entry.url,status:entry.status}
      meals.set(date + ':' + mealTypeCodes[type],{date,type:mealTypeCodes[type],meal})
    }
    const groceries = new Map()
    for (const [week,items] of groceriesByWeek) for (const {id,name,quantity,aisle,done,ingredientId,recipeId} of items) {
      groceries.set(id,{id,week:isoDay(week),item:{name,quantity,aisle,done:Boolean(done),ingredientId,recipeId}})
    }
    const {weekStartDay,language,theme,accent,customAccent} = state
    const preferences = new Map([
      ['settings',{weekStartDay,language,theme,accent,customAccent}],
      ['sections',[...grocerySections]],['types',[...recipeTypeOptions]],['units',[...units]],
    ])
    for (const [key,aisle] of groceryPreferences) preferences.set('aisle:' + key,aisle)
    for (const [section,order] of groceryOrderBySection) preferences.set('order:' + section,[...order])
    for (const [key,{name,weeks}] of groceryCatalog) preferences.set('catalog:' + key,{name,weeks:[...weeks].map(isoDay)})
    return {recipes:savedRecipes,meals,groceries,preferences}
  }

  function hydrate(data) {
    recipes.length = 0
    for (const entries of [mealsByDate,groceriesByWeek,groceryPreferences,groceryCatalog,groceryOrderBySection,ingredientIds,state.checkedSteps]) entries.clear()
    Object.assign(state,defaultSettings)
    const prefs = data.preferences
    const savedSettings = prefs.settings ?? {}
    for (const key of ['weekStartDay','language','theme','accent','customAccent']) {
      if (typeof savedSettings[key] === 'string') state[key] = savedSettings[key]
    }
    if (!(state.weekStartDay in weekStarts)) state.weekStartDay = 'Lundi'
    if (!/^#[0-9a-f]{6}$/i.test(state.customAccent)) state.customAccent = '#6750a4'
    state.week = todayWeek()
    for (const [key,list,defaults] of [['sections',grocerySections,defaultGrocerySections],['types',recipeTypeOptions,defaultRecipeTypes],['units',units,defaultUnits]]) {
      const saved = Array.isArray(prefs[key]) ? prefs[key].filter(value => typeof value === 'string') : []
      list.splice(0,list.length,...new Set([...saved,...defaults]))
    }
    for (const [key,value] of Object.entries(prefs)) {
      if (key.startsWith('aisle:') && typeof value === 'string') groceryPreferences.set(key.slice(6),value)
      if (key.startsWith('order:') && Array.isArray(value)) groceryOrderBySection.set(key.slice(6),value)
      if (key.startsWith('catalog:') && typeof value?.name === 'string' && Array.isArray(value.weeks)) {
        groceryCatalog.set(key.slice(8),{name:value.name,weeks:new Set(value.weeks.map(isoOffset))})
      }
    }
    recipes.push(...data.recipes.map(recipe => ({...recipe,count:0,ago:'',order:null})))
    for (const recipe of recipes) for (const type of recipe.types) if (!recipeTypeOptions.includes(type)) recipeTypeOptions.push(type)
    const indexById = new Map(recipes.map((recipe,index) => [recipe.id,index]))
    try {
      const saved = JSON.parse(localStorage.getItem(cookingStorageKey) || 'null')
      if (saved?.week === isoDay(state.week) && Array.isArray(saved.steps)) {
        for (const entry of saved.steps) {
          if (!Array.isArray(entry)) continue
          const [id,steps] = entry
          const index = indexById.get(id)
          if (index !== undefined && Array.isArray(steps)) state.checkedSteps.set(index,new Set(steps.filter(Number.isInteger)))
        }
      }
    } catch { /* The cooking checklist can still be used when storage is unavailable. */ }
    const typesByCode = Object.fromEntries(Object.entries(mealTypeCodes).map(([type,code]) => [code,type]))
    for (const {date,type,meal} of data.meals) {
      const offset = isoOffset(date)
      const recipe = indexById.get(meal.recipeId)
      const textMeal = meal.kind === 'RESTAURANT' || meal.kind === 'CUSTOM'
      if (recipe === undefined && !textMeal) continue
      const entries = mealsByDate.get(offset) ?? {}
      entries[typesByCode[type]] = textMeal
        ? {kind:meal.kind,name:meal.name,note:meal.note,status:meal.status}
        : {
          recipe,name:meal.name && meal.name !== recipes[recipe].name ? meal.name : undefined,
          note:meal.note,leftover:meal.leftover,url:meal.url,status:meal.status,
        }
      mealsByDate.set(offset,entries)
    }
    for (const {id,week,item} of data.groceries) {
      const day = isoOffset(week)
      const entries = groceriesByWeek.get(day) ?? []
      entries.push({id,...item})
      groceriesByWeek.set(day,entries)
      if (!grocerySections.includes(item.aisle)) grocerySections.push(item.aisle)
      if (item.ingredientId) ingredientIds.set(groceryKey(item.name),item.ingredientId)
      rememberGrocery(item,day)
    }
  }

  function refreshUsage() {
    for (const recipe of recipes) {
      recipe.count = 0
      recipe.order = null
    }
    for (const [date,entries] of mealsByDate) for (const meal of Object.values(entries)) {
      if (meal.recipe === undefined || date > todayDate || (date === todayDate && meal.status !== 'MADE') || meal.status === 'SKIPPED' || meal.leftover) continue
      const recipe = recipes[meal.recipe]
      recipe.count++
      recipe.order = Math.min(recipe.order ?? Infinity,todayDate - date)
    }
  }

  function showSync(kind,message = '') {
    if (kind === 'conflict') {
      if (syncConflicts.length !== message.length || syncConflicts.some((entry,index) => entry.stamp !== message[index].stamp)) {
        syncConflicts = message
        render()
      }
      status.innerHTML = button('Vérifier les conflits','retry-sync')
      return
    }
    if (kind === 'offline' && !offlineCopy) {
      offlineCopy = {}
      render()
    }
    if (kind === 'saved' && message) {
      const page = activePage && {...activePage,week:state.week,planTarget:state.planTarget}
      if (page) rememberPage()
      offlineCopy = null
      syncConflicts = []
      hydrate(message)
      if (page) restorePage(page)
      else showPage(view.value)
    }
    status.dataset.state = kind
    status.innerHTML = kind === 'error' ? '<span>' + ui('Enregistrement échoué. ' + message) + '</span>' + button('Réessayer','retry-sync',{icon:'retry',plain:true}) :
      kind === 'storage' ? '<span>' + ui('Impossible de conserver les modifications sur cet appareil.') + '</span>' :
      kind === 'saving' ? '<span>' + ui('Enregistrement…') + '</span>' : ''
  }

  function conflictDialog() {
    if (!syncConflicts.length) return ''
    const labels = {recipes:'Recette',meals:'Repas',groceries:'Article',groceryChecks:'Article',preferences:'Préférences'}
    const describe = (value,kind) => {
      if (value === null) return ui('Supprimé')
      if (kind === 'groceryChecks') return ui(value ? 'Coché' : 'Non coché')
      if (kind === 'meals') return esc([value.name,value.note].filter(Boolean).join(' · '))
      if (kind === 'recipes') return esc([value.name,value.markdown || value.notes].filter(Boolean).join(' · ').slice(0,240))
      return esc(Object.values(value).flat().join(' · '))
    }
    return `<dialog class="combined-ingredient-dialog" data-sync-conflict aria-labelledby="sync-conflict-title">${stack(
      `<h3 id="sync-conflict-title">${ui('Conflit de synchronisation')}</h3><p>${ui('Ces éléments ont changé ici et sur le serveur. Choisissez la version à garder pour ces éléments.')}</p>` +
      `<ul>${syncConflicts.map(({kind,name,current,local}) => `<li>${ui(labels[kind])}${name ? ' · ' + esc(name) : ''}
        <br><strong>${ui('Ma version')}</strong> · ${describe(local,kind)}
        <br><strong>${ui('Version du serveur')}</strong> · ${describe(current,kind)}</li>`).join('')}</ul>` +
      row(button('Garder le serveur','resolve-sync:server') + button('Garder mes modifications','resolve-sync:local',{primary:true}),true)
    )}</dialog>`
  }

  async function startWorkspace(data,offline) {
    hydrate(data)
    const confirmed = snapshot()
    const queued = await readQueuedChanges()
    if (lifecycle.signal.aborted) return
    if (queued.length) hydrate(workspaceData(applyChanges(confirmed,queued.map(entry => entry.patch))))
    sync = createSync(confirmed,snapshot,showSync,lifecycle.signal,offline)
    const page = activePage ?? window.history.state?.mealPlannerPage
    if (page) restorePage(page)
    else if (offline) showPage('groceries')
    else {
      render()
      revealPlannerDate(todayDate)
    }
  }

  async function boot() {
    if (loadingWorkspace) return
    loadingWorkspace = true
    if (!offlineCopy) layout.innerHTML = '<p class="combined-loading" role="status">' + ui('Chargement…') + '</p>'
    const copy = await readOfflineCopy()
    try {
      if (lifecycle.signal.aborted) return
      const signal = copy ? AbortSignal.any([lifecycle.signal,AbortSignal.timeout(4000)]) : lifecycle.signal
      const data = await loadWorkspace(signal)
      if (lifecycle.signal.aborted) return
      offlineCopy = null
      await startWorkspace(data,false)
    } catch (error) {
      if (lifecycle.signal.aborted) return
      if (copy && (!error.status || error.status >= 500 || error.status === 408)) {
        if (!offlineCopy) {
          offlineCopy = copy
          await startWorkspace(copy.data,true)
        }
        return
      }
      offlineCopy = null
      layout.innerHTML = '<p class="combined-loading" role="alert">' + ui('Impossible de charger le planificateur. ' + error.message) + '</p>' + button('Réessayer','retry-load',{icon:'retry',plain:true})
    } finally {
      loadingWorkspace = false
    }
  }
  const note = text => text ? `<p class="combined-note">${esc(text)}</p>` : ''
  const normalize = value => (value || '').toLocaleLowerCase('fr-CA').replaceAll('œ','oe').normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/[^a-z0-9]+/g,' ').trim()
  const groceryKey = name => normalize(name) || name.trim().toLocaleLowerCase('fr-CA')
  const groceryWeek = () => startOfWeek(state.week + 6,1)

  function groceryOrder(section) {
    if (!groceryOrderBySection.has(section)) groceryOrderBySection.set(section,[])
    return groceryOrderBySection.get(section)
  }

  function rememberGrocery(item,week = groceryWeek()) {
    const key = groceryKey(item.name)
    if (!groceryCatalog.has(key)) groceryCatalog.set(key,{name:item.name,weeks:new Set()})
    groceryCatalog.get(key).weeks.add(week)
    if (!groceryPreferences.has(key)) groceryPreferences.set(key,item.aisle)
    const order = groceryOrder(item.aisle)
    if (!order.includes(key)) order.push(key)
  }


  function groceryItems() {
    const monday = groceryWeek()
    if (!groceriesByWeek.has(monday)) groceriesByWeek.set(monday,[])
    return groceriesByWeek.get(monday)
  }

  function preferredSection(name,fallback = 'Autres') {
    return groceryPreferences.get(groceryKey(name)) ?? fallback
  }

  function orderedGroceries(items,section) {
    const ranks = new Map((groceryOrderBySection.get(section) ?? []).map((key,index) => [key,index]))
    const rank = item => ranks.get(groceryKey(item.name)) ?? ranks.size
    return items.map((item,index) => ({item,index})).filter(({item}) => !item.done && item.aisle === section).sort((a,b) => rank(a.item) - rank(b.item))
  }

  function addGrocery(name,quantity,fallback,recipeId) {
    const list = groceryItems()
    let item = list.find(entry => groceryKey(entry.name) === groceryKey(name))
    if (item) {
      if (quantity) item.quantity = quantity
      item.done = false
    } else {
      item = {id:makeId(),name,quantity,aisle:preferredSection(name,fallback),ingredientId:ingredientIds.get(groceryKey(name)),recipeId}
      list.push(item)
    }
    rememberGrocery(item)
  }
  const defaultUnits = ['','g','kg','mg','ml','L','tête','tasse','c. à soupe','c. à thé','filet','gousse','pincée','tranche','conserve','bouquet','unité']
  const units = [...defaultUnits]
  const unitAliases = { filets:'filet', têtes:'tête', tasses:'tasse', gousses:'gousse', tranches:'tranche', conserves:'conserve', cup:'tasse', cups:'tasse', tbsp:'c. à soupe', tsp:'c. à thé', 'c. à s.':'c. à soupe', 'c. à t.':'c. à thé' }
  const amountPattern = '[0-9]+(?:[.,/][0-9]+| +[0-9]+/[0-9]+| *[¼½¾⅓⅔⅛⅜⅝⅞])?|[¼½¾⅓⅔⅛⅜⅝⅞]'
  const preparationTitles = ['preparation','instructions','directions','etapes','methode','method']
  const ingredientTitles = ['ingredients','ingredient list','liste des ingredients']
  const recipeDetailFields = [
    {key:'portions',label:'Portions',headings:['portions','servings','rendement','yield']},
    {key:'prepTime',label:'Temps de préparation',headings:['temps de preparation','prep time','preparation time']},
    {key:'cookTime',label:'Temps de cuisson',headings:['temps de cuisson','cook time','cooking time']},
  ]

  function splitIngredientQuantity(quantity) {
    const [, amount = '', rawUnit = ''] = quantity.match(new RegExp('^(' + amountPattern + ')\\s*(.*)$','u')) || ['',quantity,'']
    return {amount,unit:unitAliases[rawUnit] || rawUnit}
  }

  function ingredientDraft() {
    return state.draftIngredients ??= state.creating ? [] : currentRecipe().ingredients.filter(entry => !entry[3]).map(([name,quantity,pantry,,group,preparation]) =>
      ({name,...splitIngredientQuantity(quantity),pantry,group,preparation}))
  }

  function ingredientQuantity({amount,unit}) {
    return [amount.trim(),unit].filter(Boolean).join(' ')
  }

  function parseIngredientLine(text,line) {
    const entry = text.trim().replace(/^(?:[-*+•]|\d+[.)])\s+/,'').replace(/^\*\*(.+)\*\*$/,'$1').trim()
    const separators = [...entry.matchAll(/\\[\\|]|\|/g)].filter(([token]) => token === '|')
    if (separators.length >= 2) {
      const [first,second,third] = separators.map(match => match.index)
      const [amount,unit,name] = [entry.slice(0,first),entry.slice(first + 1,second),entry.slice(second + 1,third)]
        .map(column => column.trim().replace(/\\([\\|])/g,'$1'))
      const markdownPreparation = third === undefined ? undefined : entry.slice(third + 1).trim().replace(/\\([\\|])/g,'$1')
      return {name,amount,unit:unitAliases[unit] || unit,line,markdownPreparation}
    }
    const explicit = entry.match(/^(.+?)\s*:\s+(.+)$/)
    if (explicit) return {name:explicit[1],...splitIngredientQuantity(explicit[2]),line}
    const quantity = entry.match(new RegExp('^(' + amountPattern + ')(?=\\s|[a-zA-Z]|$)\\s*(.*)$','u'))
    if (!quantity || !quantity[2]) return {name:entry,amount:'',unit:'',line}
    const [,amount,rest] = quantity
    const knownUnits = [...units.filter(Boolean),...Object.keys(unitAliases)].sort((a,b) => b.length - a.length)
    const rawUnit = knownUnits.find(unit => rest.toLocaleLowerCase('fr-CA').startsWith(unit.toLocaleLowerCase('fr-CA') + ' ')) || ''
    const remaining = rest.slice(rawUnit.length).trim()
    const name = rawUnit ? remaining.replace(/^(?:de |d['’])/i,'') : remaining
    return {name,amount,unit:unitAliases[rawUnit] || rawUnit,line}
  }

  function markdownRecipeTitle(source) {
    const heading = source.match(/^(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)/)
    if (!heading) return null
    const name = heading[1].trim().replace(/[ \t]+#+$/,'')
    const label = normalize(name)
    const detailLabel = normalize(name.split(':',1)[0])
    if (!name || ingredientTitles.includes(label) || preparationTitles.includes(label) ||
      recipeDetailFields.some(({headings}) => headings.includes(detailLabel))) return null
    return {name,end:heading[0].length,line:heading[0].split(/\r?\n/).length - 1}
  }

  function splitRecipeMarkdown(source) {
    const title = markdownRecipeTitle(source)
    const preparation = []
    const ingredients = []
    const details = {}
    let inIngredients = false
    let ingredientLevel = 6
    let ingredientHeading = null
    let markdownGroup = null
    let detail
    source.split(/\r?\n/).forEach((text,line) => {
      if (line === title?.line) return
      const heading = text.match(/^\s{0,3}(#{1,6})\s+(.+)$/)
      const headingText = heading?.[2].replace(/\s+#+\s*$/,'').trim()
      const label = normalize(headingText ?? text.trim())
      const startsPreparation = preparationTitles.includes(label)
      const colon = headingText?.indexOf(':') ?? -1
      const fieldLabel = colon === -1 ? label : normalize(headingText.slice(0,colon))
      const field = heading && (!inIngredients || heading[1].length <= ingredientLevel) &&
        recipeDetailFields.find(({headings}) => headings.includes(fieldLabel))
      if (field) {
        inIngredients = false
        detail = field.key
        details[detail] ??= []
        if (colon !== -1) details[detail].push(headingText.slice(colon + 1).trim())
      } else if (ingredientTitles.includes(label) && (heading || /^[*\s]*[\p{L} ][\p{L} *:\s]*$/u.test(text))) {
        detail = undefined
        inIngredients = true
        ingredientLevel = heading?.[1].length ?? 6
        ingredientHeading ??= line
        markdownGroup = null
      } else if (inIngredients && heading && heading[1].length > ingredientLevel && !startsPreparation) {
        markdownGroup = headingText.slice(0,250)
      } else if (heading || startsPreparation) {
        detail = undefined
        inIngredients = false
        preparation.push(text)
      } else if (inIngredients) {
        if (text.trim() && !/^\s*(?:---+|[-*+•])\s*$/.test(text)) ingredients.push({...parseIngredientLine(text,line),markdownGroup})
      } else if (detail) {
        details[detail].push(text.trim())
      } else {
        preparation.push(text)
      }
    })
    return {preparation:preparation.join('\n').trim(),ingredients,ingredientHeading,
      details:Object.fromEntries(Object.entries(details).map(([key,lines]) => [key,lines.filter(Boolean).join(' ')]))}
  }

  const editorMarkdown = () => state.draftMarkdown ?? (state.creating ? '' : currentRecipe().markdown)

  function editorRecipeName(source) {
    if (state.recipeName !== undefined) return state.recipeName
    const title = markdownRecipeTitle(source)?.name
    if (state.creating) return title ?? ''
    const item = currentRecipe()
    if (title && title !== markdownRecipeTitle(item.markdown)?.name) return title
    return item.name
  }

  function editorIngredients(source = editorMarkdown()) {
    const manual = ingredientDraft().map((entry,manualIndex) => ({...entry,manualIndex}))
    const recipe = state.creating ? null : currentRecipe()
    const saved = recipe?.ingredients.filter(ingredient => ingredient[3]) ?? []
    const original = recipe ? splitRecipeMarkdown(recipe.markdown).ingredients.filter(entry => normalize(entry.name)) : []
    const savedImported = new Map()
    for (const [index,[name,,pantry,,group,preparation]] of saved.entries()) {
      const key = normalize(name)
      const matches = savedImported.get(key) ?? []
      matches.push({
        pantry,
        group:group === original[index]?.markdownGroup ? null : group,
        preparation:original[index]?.markdownPreparation === undefined ? preparation : undefined,
      })
      savedImported.set(key,matches)
    }
    const importedNames = new Set()
    const occurrences = new Map()
    const imported = splitRecipeMarkdown(source).ingredients.flatMap(entry => {
      const key = normalize(entry.name)
      if (!key) return []
      importedNames.add(key)
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key,occurrence + 1)
      const metadataKey = key + ':' + occurrence
      const manualMatch = manual.find(item => normalize(item.name) === key)
      const savedMatch = savedImported.get(key)?.[occurrence]
      const metadata = state.ingredientOverrides?.get(metadataKey) ?? {
        pantry:manualMatch?.pantry ?? savedMatch?.pantry,
        group:manualMatch?.group ?? savedMatch?.group,
        preparation:manualMatch?.preparation ?? savedMatch?.preparation,
      }
      return [{...entry,...metadata,group:metadata.group ?? entry.markdownGroup,
        preparation:entry.markdownPreparation ?? metadata.preparation,metadataKey}]
    })
    return [...manual.filter(entry => !importedNames.has(normalize(entry.name))),...imported]
  }

  function distance(left, right) {
    let previous = Array.from({ length:right.length + 1 }, (_,index) => index)
    let beforePrevious
    for (const [index, character] of [...left].entries()) {
      const next = [index + 1]
      for (const [rightIndex, other] of [...right].entries()) {
        const swapped = index > 0 && rightIndex > 0 && character === right[rightIndex - 1] && left[index - 1] === other
        next.push(Math.min(next[rightIndex] + 1, previous[rightIndex + 1] + 1, previous[rightIndex] + Number(character !== other),
          swapped ? beforePrevious[rightIndex - 1] + 1 : Infinity))
      }
      beforePrevious = previous
      previous = next
    }
    return previous[right.length]
  }

  function fuzzy(query, text) {
    const haystack = normalize(text)
    return normalize(query).split(' ').every(word => haystack.includes(word) ||
      (word.length >= 4 && haystack.split(' ').some(term => distance(word,term) <= (word.length > 7 ? 2 : 1))))
  }

  function inlineMarkdown(value) {
    const inline = /\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g
    let result = ''
    let offset = 0
    for (const match of value.matchAll(inline)) {
      const [token,code,label,url,bold,italic] = match
      result += esc(value.slice(offset,match.index))
      if (code) result += '<code>' + esc(code) + '</code>'
      else if (url) result += '<a target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + esc(label) + '</a>'
      else if (bold) result += '<strong>' + esc(bold) + '</strong>'
      else result += '<em>' + esc(italic) + '</em>'
      offset = match.index + token.length
    }
    return result + esc(value.slice(offset))
  }

  function markdown(value,checkedSteps) {
    let nextStep = 0
    function listItem(text) {
      const content = inlineMarkdown(text)
      if (!checkedSteps) return `<li>${content}</li>`
      const step = nextStep++
      return `<li><label class="combined-step"><input type="checkbox" data-step-check="${step}" ${checkedSteps.has(step) ? 'checked' : ''}><span class="combined-step-number">${step + 1}.</span><span class="combined-step-text">${content}</span></label></li>`
    }
    const listClass = checkedSteps ? ' class="combined-steps"' : ''
    const blocks = value.replace(/^([ \t]{0,3}#{1,3}[ \t]+[^\n]+)$/gm,'\n\n$1\n\n').split(/\n\s*\n/)
    return blocks.map(block => block.trim()).filter(Boolean).map(block => {
      if (/^#{1,3} /.test(block)) return `<h3>${inlineMarkdown(block.replace(/^#{1,3} /,''))}</h3>`
      if (/^---+$/.test(block)) return '<hr>'
      const parts = block.split('\n')
      if (parts.every(part => /^\d+\. /.test(part))) return `<ol${listClass}>${parts.map(part => listItem(part.replace(/^\d+\. /,''))).join('')}</ol>`
      if (parts.every(part => /^[-*] /.test(part))) return `<ul${listClass}>${parts.map(part => listItem(part.slice(2))).join('')}</ul>`
      if (parts.every(part => /^> /.test(part))) return `<blockquote>${parts.map(part => inlineMarkdown(part.slice(2))).join('<br>')}</blockquote>`
      return `<p>${parts.map(inlineMarkdown).join('<br>')}</p>`
    }).join('')
  }

  function today() {
    const context = go('Imprimer / PDF','print',{icon:'printer'})
    const agenda = plan().map((meals,index) => {
      const current = isToday(index)
      const date = dayCaption(index)
      const displayed = types.filter(type => name(meals[type]))
      const cards = types.map(type => {
        const meal = meals[type]
        if (!name(meal)) return `<div class="combined-box combined-meal-drop-slot" data-meal-drop="${index}:${type}" aria-label="${ui('Déplacer le repas · ' + date + ' · ' + t(type))}"><strong>${ui(type)}</strong></div>`
        const label = name(meal)
        const detail = meal.kind === 'RESTAURANT' && meal.name ? t(type) + ' · ' + t('Restaurant') : t(type)
        const action = meal.kind
          ? tile('Modifier ' + label,'open-text-meal:' + index + ':' + type,label,detail,true)
          : tile('Ouvrir la recette · ' + label,'recipe:' + meal.recipe,label,detail,true)
        return `<section class="combined-box combined-tile" data-hold-meal="${index}:${type}" data-meal-drop="${index}:${type}">${stack(row(action,true) + note(meal.note))}</section>`
      }).join('')
      const add = displayed.length < types.length ? button('Ajouter un repas le ' + date,'plan-meal:' + index,{icon:'plus',plain:true}) : ''
      return `<section class="combined-agenda-day ${current ? 'combined-current-day' : ''}" data-planner-date="${state.week + index}" ${current ? 'aria-current="date"' : ''} ${!displayed.length ? `data-empty-meal-day="${index}"` : ''}>
        <header><div>${current ? '<span class="combined-today-label">' + ui('Aujourd’hui') + '</span>' : ''}<h3>${esc(date)}</h3></div>${add}</header>
        ${cards}
      </section>`
    }).join('')
    return title('Planificateur','',{context,subtitle:weekButton(state.week,'planner')}) +
      `<div class="combined-agenda">${agenda}</div>`
  }

  function mealSources(day,week = state.week) {
    return Array.from({length:7},(_,index) => week + day - index - 1).flatMap(date => types.flatMap(type => {
      const meal = mealsByDate.get(date)?.[type]
      return meal?.recipe !== undefined ? [{meal,id:date + ':' + type,label:dayCaption(0,date) + ' · ' + name(meal)}] : []
    }))
  }

  function mealTextField(draft) {
    const restaurant = draft.textKind === 'RESTAURANT'
    const label = restaurant ? 'Nom du restaurant (facultatif)' : 'Texte du repas'
    return `<label>${ui(label)}<input data-plan-part="text" maxlength="250" value="${esc(draft.text)}" ${restaurant ? '' : 'required'}></label>`
  }

  function validatedMealText(draft) {
    const text = draft.text.trim()
    if (draft.textKind !== 'CUSTOM' || text) return text
    const field = layout.querySelector('[data-plan-part="text"]')
    field.value = ''
    field.reportValidity()
    return null
  }

  function mealPlannerPopup() {
    const draft = state.mealPlan
    if (!draft) return ''
    if (draft.existingType) return mealActionsPopup(draft)
    const schedulingRecipe = draft.recipe !== undefined
    const available = schedulingRecipe ? types : types.filter(type => !name(plan(draft.week)[draft.day][type]))
    const sources = mealSources(draft.day,draft.week)
    const options = (label,field,items) => `<label>${ui(label)}<select data-plan-part="${field}" required>
      <option value="">${ui('Choisir…')}</option>${items.map(([id,name]) => `<option value="${esc(id)}" ${id === draft[field] ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>`
    const dayControl = schedulingRecipe
      ? `<div class="combined-week-navigation">
          ${button('Semaine précédente','schedule-week:-7',{icon:'previous',plain:true})}
          ${weekButton(draft.week,'schedule')}
          ${button('Semaine suivante','schedule-week:7',{icon:'next',plain:true})}
        </div><label>${ui('Jour')}<select data-plan-part="day">${days.map((_,day) => `<option value="${day}" ${day === draft.day ? 'selected' : ''}>${esc(dayCaption(day,draft.week))}</option>`).join('')}</select></label>`
      : meta(dayCaption(draft.day,draft.week))
    const occupied = schedulingRecipe && name(plan(draft.week)[draft.day][draft.type])
    const save = () => row(button('Enregistrer le repas','save-plan',{icon:'save',primary:true,extra:'combined-dialog-save',disabled:Boolean(occupied && !draft.replace)}),true)
    let detail
    if (schedulingRecipe) {
      detail = (occupied ? `<label class="combined-check-row"><input type="checkbox" data-plan-replace ${draft.replace ? 'checked' : ''}><span>${ui('Remplacer ' + occupied)}</span></label>` : '') + save()
    } else {
      detail = lines(tile('Ouvrir la bibliothèque de recettes','browse-plan-recipes',t('Recette existante'),'Choisir dans la bibliothèque') +
        tile('Créer une recette pour ce repas','create-plan-recipe',t('Personnaliser'),'Créer une nouvelle recette') +
        tile('Restaurant','plan-text:RESTAURANT',t('Restaurant')) +
        tile('Texte personnalisé','plan-text:CUSTOM',t('Texte personnalisé')) +
        (sources.length ? tile('Choisir des restes','show-plan-leftovers',t('Restes'),'Choisir un repas d’un autre jour') : '')) +
        (draft.textKind ? mealTextField(draft) + save() :
          draft.showLeftovers ? options('Repas précédent','leftover',sources.map(({id,label}) => [id,label])) + save() : '')
    }
    const cancel = button('Annuler','close-plan',{icon:'close',plain:true})
    const header = row(cancel + heading('Planifier un repas'))
    return `<dialog class="combined-ingredient-dialog" data-plan-popup aria-label="Planifier un repas">${stack(header +
      (schedulingRecipe ? meta(recipes[draft.recipe].name) : '') + dayControl +
      `<label>${ui('Type de repas')}<select data-plan-part="type">${available.map(type => `<option value="${esc(type)}" ${type === draft.type ? 'selected' : ''}>${ui(type)}</option>`).join('')}</select></label>` +
      detail
    )}</dialog>`
  }

  function mealActionsPopup(draft) {
    const {day,existingType} = draft
    return `<dialog class="combined-ingredient-dialog" data-plan-popup aria-labelledby="combined-plan-title">${stack(
      row(button('Annuler','close-plan',{icon:'close',plain:true}) + '<h3 id="combined-plan-title">' + ui('Actions du repas') + '</h3>') +
      (draft.textKind ? mealTextField(draft) : meta(name(plan()[day][existingType]))) +
      `<label>Note<textarea rows="3" data-plan-part="note" placeholder="${ui('Ajouter une note…')}">${esc(draft.note)}</textarea></label>` +
      row(button('Supprimer ce repas','delete-held-meal',{icon:'delete',plain:true}) + button(draft.textKind ? 'Enregistrer le repas' : 'Enregistrer la note','save-meal-note',{icon:'save',primary:true,extra:'combined-dialog-save'}),true)
    )}</dialog>`
  }

  function weekTable() {
    const visible = types.filter(type => type !== 'Déjeuner' || plan().some(day => name(day.Déjeuner)))
    const header = '<tr><th scope="col">' + ui('Jour') + '</th>' + visible.map(type => `<th scope="col">${ui(type)}</th>`).join('') + '</tr>'
    const rows = plan().map((meals,index) => {
      return `<tr><th scope="row">${dayName(index).slice(0,3)} ${dateOfWeek(index).getUTCDate()}</th>${visible.map(type => {
        const meal = meals[type]
        return `<td>${esc(name(meal))}${meal?.note ? `<small class="combined-meta">${esc(meal.note)}</small>` : ''}</td>`
      }).join('')}</tr>`
    }).join('')
    return `<table class="combined-table" aria-label="Grille des repas"><thead>${header}</thead><tbody>${rows}</tbody></table>`
  }

  function printView() {
    return title('Aperçu avant impression','Format lettre',{context:button('Imprimer ou enregistrer en PDF','print-week',{icon:'printer',primary:true})}) +
      `<section class="combined-sheet"><h3>${ui('Plan des repas')} · ${esc(range())}</h3>${weekTable()}</section>`
  }

  function matches() {
    const ingredientQuery = state.ingredientFilter.split(',').map(term => term.trim()).filter(Boolean)
    return recipes.map((recipe,index) => ({recipe,index})).filter(({ recipe }) =>
      recipe.archived === Boolean(state.showArchivedRecipes) && (state.typeFilter === 'Tous les types' || recipe.types.includes(state.typeFilter)) &&
      (!state.tagFilter.trim() || recipe.tags.some(tag => fuzzy(state.tagFilter,tag))) &&
      (!ingredientQuery.length || ingredientQuery[state.ingredientMode === 'Tous les ingrédients' ? 'every' : 'some'](term => recipe.ingredients.some(([ingredient]) => fuzzy(term,ingredient)))) &&
      fuzzy(state.query, [recipe.name,...recipe.types,...recipe.tags,...recipe.ingredients.map(([item]) => item)].join(' '))
    ).sort((a,b) => {
      if (state.sort === 'Dernière utilisation') return (a.recipe.order ?? Infinity) - (b.recipe.order ?? Infinity)
      if (state.sort === 'Type') return (a.recipe.types[0] || '').localeCompare(b.recipe.types[0] || '','fr-CA')
      return Number(b.recipe.favorite) - Number(a.recipe.favorite) || a.recipe.name.localeCompare(b.recipe.name,'fr-CA')
    })
  }

  function recipeRows() {
    const matchesList = matches()
    const choosing = Boolean(state.planTarget)
    return matchesList.length ? lines(matchesList.map(({recipe,index}) => `<div class="combined-recipe-row">
      ${tile((choosing ? 'Planifier ' : 'Ouvrir ') + recipe.name,(choosing ? 'select-plan-recipe:' : 'recipe:') + index,recipe.name,[...recipe.types.map(t),...recipe.tags,recipe.count + ' ' + t(recipe.count === 1 ? 'utilisation' : 'utilisations')].join(' · '))}
      ${choosing ? '' : button('Planifier ' + recipe.name,'schedule-recipe:' + index,{icon:'calendar-days',plain:true})}
    </div>`).join('')) : meta('Aucune recette trouvée.')
  }

  function library() {
    const filters = recipeTypeOptions.slice().sort((a,b) => a.localeCompare(b,'fr-CA'))
    const target = state.planTarget
    const planning = target ? dayCaption(target.day,target.week) + ' · ' + t(target.type) : ''
    const chat = new URL('https://chatgpt.com/')
    chat.searchParams.set('q',recipePrompt(locale()))
    const chatLink = `<a class="combined-chat-link" href="${esc(chat.href)}" target="_blank" rel="noopener noreferrer">${ui('Ouvrir ChatGPT')}</a>`
    return title('Recettes',planning,{context:chatLink,add:button('Nouvelle recette','new-recipe',{icon:'plus',primary:true})}) + stack(
      `<div class="combined-filters"><div class="combined-search">${input('Rechercher','query',state.query,'Nom, type ou ingrédient')}</div>` +
      dropdown('Type','typeFilter',['Tous les types',...filters],state.typeFilter) +
      dropdown('Trier par','sort',['Nom','Type','Dernière utilisation'],state.sort) + '</div>' +
      '<details data-recipe-filters><summary>' + ui('Autres filtres') + '</summary>' + stack(input('Étiquette','tagFilter',state.tagFilter) +
        input('Ingrédients','ingredientFilter',state.ingredientFilter,'Ex. poulet, citron') + dropdown('Correspondance','ingredientMode',['Un des ingrédients','Tous les ingrédients'],state.ingredientMode) +
        `<label class="combined-check-row"><input type="checkbox" data-archived-recipes ${state.showArchivedRecipes ? 'checked' : ''}>${ui('Afficher seulement les recettes archivées')}</label>`) + '</details>' +
      `<div data-recipe-results aria-live="polite">${recipeRows()}</div>`
    )
  }

  function stats(recipe) {
    const text = recipe.count ? t('Dernière fois') + ' ' + new Intl.RelativeTimeFormat(locale(),{numeric:'auto'}).format(-recipe.order,'day') : t('Jamais préparée')
    return `<p class="combined-meta combined-fine"><strong>${recipe.count} ${ui(recipe.count === 1 ? 'utilisation' : 'utilisations')}</strong> · ${esc(text)}</p>`
  }

  function ingredientSections(rows) {
    const sections = new Map([['',[]]])
    for (const {group,markup} of rows) {
      const title = group?.trim() || ''
      const items = sections.get(title) ?? []
      items.push(markup)
      sections.set(title,items)
    }
    return [...sections].filter(([,items]) => items.length).map(([title,items]) =>
      `<div>${title ? `<h4 class="combined-ingredient-section-title">${esc(title)}</h4>` : ''}<ul class="combined-ingredients">${items.join('')}</ul></div>`
    ).join('')
  }

  function ingredientText(name,quantity,preparation) {
    return `${quantity ? esc(quantity) + ' ' : ''}${esc(name)}${preparation ? `<div class="combined-meta">${esc(preparation)}</div>` : ''}`
  }

  function recipeDetailsMarkup(details,yieldText) {
    const entries = recipeDetailFields
      .filter(({key}) => details[key])
      .map(({key,label}) => [label,details[key]])
    if (!details.portions && yieldText) entries.unshift(['Rendement',yieldText])
    return entries.length ? `<dl class="combined-recipe-details">${entries.map(([label,value]) =>
      `<div><dt class="combined-meta">${ui(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''
  }

  function recipe() {
    const item = currentRecipe()
    const parsed = splitRecipeMarkdown(item.markdown)
    const ingredients = box(stack(item.ingredients.length ? row(heading('Ingrédients') + button('Ajouter les ingrédients à l’épicerie','start-pick',{icon:'ingredientList',plain:true}),true) +
      ingredientSections(item.ingredients.map(([label,amount,,,group,preparation]) => ({
        group,markup:`<li>${ingredientText(label,amount,preparation)}</li>`,
      }))) :
      heading('Ingrédients') + meta('Aucun ingrédient renseigné.')))
    const instructions = box(stack(markdown(parsed.preparation,state.checkedSteps.get(state.recipe) ?? new Set()) || heading('Préparation') + meta('Aucune instruction renseignée.')))
    const url = /^(https?):\/\/[^\s]+$/i.test(item.url) ? item.url : ''
    return title(item.name,'',{literal:true,
      context:button('Favori','favorite-recipe',{icon:'favorite',plain:true,pressed:item.favorite}) + button('Modifier','edit-recipe',{icon:'pencil',plain:true}) + button('Planifier ' + item.name,'schedule-recipe:' + state.recipe,{icon:'calendar-days',primary:true}),
    }) +
      stack(recipeDetailsMarkup(parsed.details,item.yield) + recipeChips(item) + stats(item) + (item.notes ? note(item.notes) : '') + (url ? '<p><a target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + ui('Recette originale') + '</a></p>' : '') + split(ingredients,instructions))
  }

  function draftRecipeChips() {
    const source = state.creating ? {types:[],tags:[]} : currentRecipe()
    return state.recipeChips ??= {types:source.types.slice(),tags:source.tags.slice()}
  }

  function recipeChips({types,tags},editable = false) {
    if (!types.length && !tags.length && !editable) return ''
    const group = (items,kind) => items.map((label,index) => `<span class="combined-chip ${kind === 'tags' ? 'combined-chip-label' : ''}"><span>${kind === 'types' ? ui(label) : esc(label)}</span>${editable ? button('Retirer ' + label,'remove-recipe-chip:' + kind + ':' + index,{icon:'close',plain:true}) : ''}</span>`).join('')
    const add = editable ? button('Ajouter un type ou une étiquette','show-recipe-tag',{icon:'plus',plain:true,pressed:Boolean(state.addingRecipeTag)}) : ''
    return `<div class="combined-chips" role="group" aria-label="Types et étiquettes">${group(types,'types')}${group(tags,'tags')}${add}</div>`
  }

  function recipeTypePicker() {
    const {types} = draftRecipeChips()
    const options = recipeTypeOptions.map((type,index) => button(type,'toggle-recipe-type:' + index,{pressed:types.includes(type)})).join('')
    const field = (label,key,hint,kind) => `<div class="combined-tag-input">${input(label,key,state[key],hint)}${button('Enregistrer ' + label.toLowerCase(),'add-recipe-chip:' + kind,{icon:'save',plain:true})}</div>`
    return box(stack(heading('Types') + `<div class="combined-chips combined-type-picker" role="group" aria-label="Types existants">${options}</div>` +
      field('Nouveau type','recipeTypeInput','Ex. Collation','types') + field('Nouvelle étiquette','recipeTagInput','Ex. Rapide','tags')))
  }

  function suggestionRows(query) {
    const names = [...new Set(recipes.flatMap(item => item.ingredients.map(([label]) => label)))]
    return query.trim().length >= 2 ? names.filter(label => fuzzy(query,label)).slice(0,4).map(label =>
      button(label,'known:' + label,{literal:true})).join('') : ''
  }

  function ingredientListMarkup(source) {
    return stack(ingredientSections(editorIngredients(source).map((ingredient,index) => {
      const quantity = ingredientQuantity(ingredient)
      return {group:ingredient.group,markup:`<li><div class="combined-ingredient">
        <div class="combined-ingredient-name">${ingredientText(ingredient.name,quantity,ingredient.preparation)}</div>
        ${button('Modifier ' + ingredient.name,'edit-ingredient:' + index,{icon:'pencil',plain:true})}
      </div></li>`}
    })))
  }

  function updateMarkdownDraft(source) {
    state.draftMarkdown = source
    const nameField = layout.querySelector('[data-field="recipeName"]')
    if (nameField) nameField.value = editorRecipeName(source)
    const ingredients = layout.querySelector('[data-editor-ingredients]')
    if (ingredients) ingredients.innerHTML = ingredientListMarkup(source)
  }

  function insertRecipeTemplate() {
    if (state.previewMarkdown) {
      state.previewMarkdown = false
      render()
    }
    const field = layout.querySelector('[data-field="draftMarkdown"]')
    let source = field.value
    const title = markdownRecipeTitle(source)
    const name = editorRecipeName(source).trim()
    const titleLine = title ? source.slice(0,title.end) : name ? '# ' + name : ''
    if (title) source = source.slice(title.end).replace(/^(?:[ \t]*\r?\n)+/,'')
    const {ingredientHeading,details} = splitRecipeMarkdown(source)
    const ingredientsTitle = '## ' + t('Ingrédients')
    const preparationTitle = '## ' + t('Préparation')
    const hasPreparation = source.split(/\r?\n/).some(line => preparationTitles.includes(normalize(line)))
    if (ingredientHeading === null) {
      source = ingredientsTitle + '\n\n' + (hasPreparation ? '' : preparationTitle + '\n\n') + source.trimStart()
    } else if (!hasPreparation) {
      source = source.trimEnd() + '\n\n' + preparationTitle + '\n\n'
    }
    source = recipeDetailFields.filter(({key}) => !Object.hasOwn(details,key))
      .map(({label}) => '## ' + t(label) + '\n\n').join('') + source
    if (titleLine) source = titleLine + '\n\n' + source
    const lines = source.split(/\r?\n/)
    const nextLine = splitRecipeMarkdown(source).ingredientHeading + 1
    const row = lines[nextLine]?.trim() === '' ? nextLine + 1 : nextLine
    if (!/^\s*-\s+\|\s*\|\s*(?:\|\s*)?$/.test(lines[row] ?? '')) lines.splice(row,0,'-  |  |  | ')
    const caret = lines.slice(0,row).join('\n').length + 3
    field.value = lines.join('\n')
    updateMarkdownDraft(field.value)
    field.focus()
    field.setSelectionRange(caret,caret)
  }

  function writeMarkdownIngredient(line,ingredient) {
    const metadata = editorIngredients().filter(entry => entry.line !== undefined).flatMap(entry => {
      const source = entry.line === line ? ingredient : entry
      if (!source) return []
      const {pantry,group,preparation} = source
      return [{pantry,group:group === entry.markdownGroup ? null : group,
        preparation:entry.line !== line && entry.markdownPreparation === undefined ? preparation : undefined}]
    })
    const lines = editorMarkdown().split(/\r?\n/)
    if (ingredient) {
      const columns = [ingredient.amount.trim(),ingredient.unit,ingredient.name,ingredient.preparation ?? '']
      lines[line] = '- ' + columns.map(column => column.replace(/[\\|]/g,'\\$&')).join(' | ').trimEnd()
    } else {
      lines.splice(line,1)
    }
    state.draftMarkdown = lines.join('\n')
    state.ingredientOverrides = new Map(editorIngredients().filter(entry => entry.line !== undefined)
      .map(({metadataKey},index) => [metadataKey,metadata[index]]))
  }

  function editor() {
    const item = state.creating ? emptyRecipe('') : currentRecipe()
    const source = editorMarkdown()
    const showMarkdownOptions = Boolean(state.markdownOptionsOpen)
    const parsed = state.previewMarkdown ? splitRecipeMarkdown(source) : null
    const writer = state.previewMarkdown
      ? `<div class="combined-markdown-preview combined-stack" aria-label="${ui('Aperçu de la préparation')}">${recipeDetailsMarkup(parsed.details,state.recipeYield ?? item.yield)}${markdown(parsed.preparation) || meta('Aucune instruction.')}</div>`
      : `<label>Markdown<textarea class="combined-code" rows="8" data-field="draftMarkdown" aria-describedby="combined-recipe-syntax">${esc(source)}</textarea><small id="combined-recipe-syntax" class="combined-meta"><code># ${ui('Titre de la recette')}</code><br>${ui('Ingrédients')} · <code>${ui('quantité | unité | ingrédient | préparation facultative')}</code><br>${ui('Sous-section sous « ## Ingrédients »')} · <code>### Sauce</code><br>${recipeDetailFields.map(({label}) => '<code>## ' + ui(label) + '</code>').join(' · ')}</small></label>`
    const formats = [['Titre','heading','heading'],['Gras','bold','bold'],['Italique','italic','italic'],['Liste à puces','bullets','bullets'],['Liste numérotée','numbered','list-ordered'],['Lien','link','link'],['Citation','quote','quote'],['Code en ligne','code','file-text'],['Séparateur','rule','rule']]
    const tools = showMarkdownOptions ? `<div class="combined-format-toolbar" role="group" aria-label="Mise en forme Markdown">${state.previewMarkdown ? '' : formats.map(([label,key,symbol]) =>
      button(label,'format:' + key,{icon:symbol,plain:true})).join('')}${button(state.previewMarkdown ? 'Modifier le Markdown' : 'Aperçu du rendu','toggle-markdown',{icon:state.previewMarkdown ? 'file-text' : 'preview',pressed:state.previewMarkdown,extra:'combined-preview-toggle'})}</div>` : ''
    const target = state.creating && state.planTarget
    const destination = target ? dayCaption(target.day,target.week) + ' · ' + target.type : ''
    const markdownOptions = button(showMarkdownOptions ? 'Masquer les options Markdown' : 'Afficher les options Markdown','toggle-markdown-options',{icon:'more',plain:true,pressed:showMarkdownOptions})
    const template = button('Insérer le modèle de recette','insert-recipe-template',{icon:'ingredientList',plain:true})
    const preparation = box(stack(row(heading('Préparation') + row(template + markdownOptions),true) + tools + writer))
    const ingredientPanel = box(stack(row(heading('Ingrédients') + button('Ajouter un ingrédient','add-ingredient',{icon:'plus',plain:true}),true) +
      `<div data-editor-ingredients>${ingredientListMarkup(source)}</div>`))
    return `<div class="combined-editor">${title(state.creating ? 'Nouvelle recette' : 'Modifier la recette',destination,{
      save:button(target ? 'Enregistrer et planifier' : 'Enregistrer','save-recipe',{icon:'save',primary:true}),
    }) + stack(
      input('Nom','recipeName',editorRecipeName(source)) + recipeChips(draftRecipeChips(),true) +
      (state.addingRecipeTag ? recipeTypePicker() : '') + split(preparation,ingredientPanel) +
      '<details><summary>' + ui('Autres détails') + '</summary>' + stack(input('Lien de la recette','recipeUrl',state.recipeUrl ?? item.url,'https://…') +
        input('Rendement','recipeYield',state.recipeYield ?? item.yield,'4 portions') +
        '<label>' + ui('Notes') + '<textarea rows="2" data-field="recipeNotes">' + esc(state.recipeNotes ?? item.notes) + '</textarea></label>' +
        (state.creating ? '' : row(button(item.archived ? 'Réactiver la recette' : 'Archiver la recette','archive-recipe',{icon:'archive',plain:true}) +
          button('Supprimer définitivement la recette','delete-recipe',{plain:true})))) + '</details>'
    )}${ingredientPopup()}${recipeReplacement()}</div>`
  }

  function recipeReplacement() {
    if (!state.replacement) return ''
    return `<dialog class="combined-ingredient-dialog" data-recipe-replacement aria-labelledby="combined-replacement-title">${stack(
      `<h3 id="combined-replacement-title">${ui('Remplacer la recette existante?')}</h3>` +
      `<p><strong>${esc(state.replacement.name)}</strong> · ${ui('Les repas planifiés utiliseront la nouvelle recette.')}</p>` +
      row(button('Changer le nom','rename-recipe') + button('Remplacer la recette','replace-recipe',{primary:true}),true)
    )}</dialog>`
  }

  function ingredientPopup() {
    const draft = state.ingredientEdit
    if (!draft) return ''
    const { index, name, amount, unit } = draft
    const choices = units.includes(unit) || unit === '__custom__' ? units : [...units,unit]
    const sections = [...new Set(editorIngredients().map(({group}) => group).filter(Boolean))]
    return `<dialog class="combined-ingredient-dialog" aria-labelledby="combined-ingredient-title" data-ingredient-popup>
      ${stack(row(button('Annuler','close-ingredient',{icon:'close',plain:true}) + `<h3 id="combined-ingredient-title">${ui(index === null ? 'Ajouter un ingrédient' : 'Modifier l’ingrédient')}</h3>`) + `
      <label>${ui('Ingrédient')}<input data-ingredient-part="name" value="${esc(name)}" placeholder="${ui('Ex. brocoli')}" required autofocus></label>
      <div class="combined-row" data-suggestions aria-live="polite">${index === null ? suggestionRows(name) : ''}</div>
      <div class="combined-filters">
        <label>${ui('Quantité')}<input data-ingredient-part="amount" value="${esc(amount)}" placeholder="Ex. ½"></label>
        <label>${ui('Unité')}<select data-ingredient-part="unit">${choices.map(choice => `<option value="${esc(choice)}" ${choice === unit ? 'selected' : ''}>${ui(choice || 'Sans unité')}</option>`).join('')}<option value="__custom__" ${unit === '__custom__' ? 'selected' : ''}>${ui('Autre unité…')}</option></select></label>
      </div>${unit === '__custom__' ? `<label>${ui('Nouvelle unité')}<input data-ingredient-part="customUnit" value="${esc(draft.customUnit)}" placeholder="${ui('Ex. branche')}" required></label>` : ''}
      <label>${ui('Section des ingrédients')}<input data-ingredient-part="group" list="combined-ingredient-sections" maxlength="250" value="${esc(draft.group)}" placeholder="${ui('Ex. Sauce')}"></label>
      <datalist id="combined-ingredient-sections">${sections.map(section => `<option value="${esc(section)}"></option>`).join('')}</datalist>
      <label>${ui('Instruction de préparation')}<input data-ingredient-part="preparation" maxlength="1000" value="${esc(draft.preparation)}" placeholder="${ui('Ex. haché finement')}"></label>
      <label class="combined-check-row"><input type="checkbox" data-ingredient-part="pantry" ${draft.pantry ? 'checked' : ''}>${ui('Article de garde-manger')}</label>` + row(
        (index === null ? '' : button('Retirer ' + name,'remove-ingredient',{icon:'delete',plain:true})) +
        button('Enregistrer l’ingrédient','save-ingredient',{icon:'save',primary:true,extra:'combined-dialog-save'}),true))}
    </dialog>`
  }

  function usedBy(ingredient) {
    return plan().flatMap((day,index) => Object.values(day).flatMap(meal => {
      const item = recipes[meal.recipe]
      return item?.ingredients.some(([label]) => normalize(label) === normalize(ingredient))
        ? [{item,index, recipeIndex:meal.recipe}] : []
    }))
  }

  function grocerySuggestions() {
    const query = state.newItem.trim()
    if (query.length < 2) return ''
    const rank = entry => Number(!groceryKey(entry.name).startsWith(groceryKey(query)))
    return [...groceryCatalog.values()].map((entry,index) => ({entry,index}))
      .filter(({entry}) => [...entry.weeks].some(week => week !== groceryWeek()) && fuzzy(query,entry.name))
      .sort((a,b) => rank(a.entry) - rank(b.entry) || a.entry.name.localeCompare(b.entry.name,'fr-CA'))
      .slice(0,6).map(({entry,index}) => button(entry.name,'suggest-grocery:' + index,{literal:true,hint:'Utiliser ' + entry.name})).join('')
  }

  function groceries() {
    const list = groceryItems()
    const selected = list[state.grocery]
    const uses = selected ? usedBy(selected.name) : []
    const detail = selected ? box(stack(row(`<h3 class="combined-fill">${esc(selected.name)}</h3>` +
      button('Modifier la quantité de ' + selected.name,'edit-grocery:' + state.grocery,{icon:'pencil',plain:true}) +
      button('Supprimer ' + selected.name,'delete-grocery:' + state.grocery,{icon:'delete',plain:true})) +
      meta('Recettes de la semaine') + (uses.length ?
      uses.map(({item,index,recipeIndex}) => tile('Lire ' + item.name,'recipe:' + recipeIndex,item.name,dayCaption(index))).join('') : meta('Aucune recette liée cette semaine.'))),'combined-tint') : ''
    const itemLine = (item,index) => `<div class="combined-line" ${item.done ? '' : `data-grocery-drag="${index}"`}>
      <label class="combined-check"><input type="checkbox" data-grocery="${index}" aria-label="${item.done ? 'Décocher ' : 'Cocher '}${esc(item.name)}" ${item.done ? 'checked' : ''}></label>
      ${button(item.name,'tick-grocery:' + index,{literal:true,hint:(item.done ? 'Décocher ' : 'Cocher ') + item.name,plain:true,extra:'combined-fill combined-item-name',trailing:item.quantity})}
      ${button('Détails de ' + item.name,'grocery:' + index,{icon:'info',plain:true,pressed:state.grocery === index})}
    </div>` + (state.grocery === index ? `<div class="combined-grocery-inline">${detail}</div>` : '')
    const sections = grocerySections.map(aisle => {
      const items = orderedGroceries(list,aisle).map(({item,index}) => itemLine(item,index)).join('')
      return `<section data-drop-section="${esc(aisle)}" ${items ? '' : 'class="combined-empty-section"'}><h3 class="combined-aisle" data-drag-section="${esc(aisle)}">${ui(aisle)}</h3>${items ? lines(items) : ''}</section>`
    }).join('')
    const savedWeeks = offlineCopy ? [...new Set([groceryWeek(),...groceriesByWeek.keys()])].sort((a,b) => b-a) : []
    const weekSelect = savedWeeks.length > 1 ? `<label>${ui('Semaine')}<select data-offline-grocery-week>
      ${savedWeeks.map(week => `<option value="${week}" ${week === groceryWeek() ? 'selected' : ''}>${esc(range(startOfWeek(week)))}</option>`).join('')}
    </select></label>` : ''
    const shopping = stack(weekSelect + ('<div class="combined-new-section" data-drop-new>' + ui('Nouvelle section') + '</div>') + sections +
      `<details data-checked-groceries ${state.checkedGroceriesOpen ? 'open' : ''}><summary>${ui('Articles cochés')} (${list.filter(item => item.done).length})</summary>${lines(list.map((item,index) => item.done ? itemLine(item,index) : '').join(''))}</details>`)
    const newSection = state.groceryEditor === 'section'
    const editingItem = state.groceryEditor === 'edit'
    const editorFields = newSection ? input('Nom de la section','newSection',state.newSection,'Ex. Boulangerie') :
      (editingItem ? meta(list[state.groceryEditIndex].name) : input('Article','newItem',state.newItem,'Ex. lait') +
        `<div class="combined-chips" data-grocery-suggestions aria-live="polite">${grocerySuggestions()}</div>`) +
      input('Quantité','groceryQuantity',state.groceryQuantity,'Ex. 2 ou 500 g')
    const popup = state.groceryEditor ? `<dialog class="combined-ingredient-dialog" data-grocery-popup aria-labelledby="combined-grocery-title">${stack(
      row(button('Annuler','close-grocery',{icon:'close',plain:true}) + `<h3 id="combined-grocery-title">${ui(newSection ? 'Nouvelle section' : editingItem ? 'Modifier la quantité' : 'Ajouter un article')}</h3>`) +
      editorFields +
      row(button(newSection ? 'Enregistrer la section' : 'Enregistrer l’article',newSection ? 'save-grocery-section' : 'save-grocery',{icon:'save',primary:true,extra:'combined-dialog-save'}),true)
    )}</dialog>` : ''
    return title('Épicerie',list.filter(item => !item.done).length + ' ' + t('articles à prendre'),{
      add:button('Ajouter un article','add-grocery',{icon:'plus',primary:true}),
    }) +
      (detail ? split(shopping,`<div class="combined-grocery-aside">${detail}</div>`) : shopping) + popup
  }

  function picker() {
    const item = currentRecipe()
    const ingredients = item.ingredients.map(([label,quantity,pantry],index) => `<label class="combined-line combined-check-row"><input type="checkbox" data-pick="${index}" ${state.picked.has(index) ? 'checked' : ''}><span class="combined-fill">${esc(label)}${pantry ? meta('Garde-manger') : ''}</span><small class="combined-meta">${esc(quantity)}</small></label>`).join('')
    const allSelected = state.picked.size === item.ingredients.length
    const selection = `<label class="combined-line combined-check-row"><input type="checkbox" data-pick-all aria-label="${ui('Sélectionner tous les ingrédients')}" ${allSelected ? 'checked' : ''}></label>`
    return title('Ajouter à l’épicerie',item.name,{
      add:button('Ajouter (' + state.picked.size + ')','finish-pick',{icon:'ingredientList',primary:true,disabled:state.picked.size === 0}),
    }) + lines(selection + ingredients)
  }

  function settings() {
    return title('Paramètres','',{save:button('Enregistrer','save-settings',{icon:'save',primary:true})}) + stack(
      box(stack(dropdown('Langue','language',['Français (Canada)','English (Canada)'],state.language) +
        dropdown('Apparence','theme',['Système','Clair','Foncé'],state.theme) +
        dropdown('Début de la semaine','weekStartDay',Object.keys(weekStarts),state.weekStartDay))) +
      box(stack(heading('Couleur d’accent') + row(Object.entries(accentColors).map(([color,swatch]) =>
        button(color,'accent:' + color,{swatch,pressed:state.accent === color})).join('')) +
        `<label>${ui('Couleur personnalisée')}<input class="combined-color-picker" type="color" data-custom-accent value="${esc(state.customAccent)}"></label>`))
    )
  }

  const screens = { today, print:printView, library, recipe, editor, groceries, pick:picker, settings }
  const navTrack = {today:'today',print:'today',library:'library',recipe:'library',editor:'library',groceries:'groceries',pick:'groceries'}

  let appliedTheme
  let appliedAccent
  let installColorSet = false
  function applyAppearance() {
    const theme = {Clair:'light',Foncé:'dark'}[state.theme] ?? (systemDark.matches ? 'dark' : 'light')
    const accent = accentColors[state.accent] || state.customAccent
    if (theme === appliedTheme && accent === appliedAccent && (!sync || installColorSet)) return
    appliedTheme = theme
    appliedAccent = accent

    const page = document.documentElement
    page.dataset.theme = theme
    page.style.setProperty('--seed',accent)

    const pixel = document.createElement('canvas')
    pixel.width = 1
    pixel.height = 1
    const context = pixel.getContext('2d')
    let chromeColor = theme === 'dark' ? '242424' : 'f6f6f6'
    if (context) {
      context.fillStyle = getComputedStyle(page).backgroundColor
      context.fillRect(0,0,1,1)
      const [red,green,blue,alpha] = context.getImageData(0,0,1,1).data
      if (alpha === 255) chromeColor = [red,green,blue].map(value => value.toString(16).padStart(2,'0')).join('')
    }

    document.querySelector('meta[name="theme-color"]')?.setAttribute('content','#' + chromeColor)
    // Safari saves the manifest color when it installs the Home Screen app.
    if (!sync) return
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = 'mealplanner_theme=' + chromeColor + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure
    document.querySelector('link[rel="manifest"]')?.setAttribute('href','/manifest.webmanifest?color=' + chromeColor)
    installColorSet = true
  }

  function updateDialogViewport() {
    app.style.setProperty('--dialog-viewport-top',visualViewport.offsetTop + 'px')
    app.style.setProperty('--dialog-viewport-height',visualViewport.height + 'px')
  }

  function resizeDialogViewport() {
    updateDialogViewport()
    const dialog = layout.querySelector('.combined-ingredient-dialog[open]')
    const field = document.activeElement
    if (!dialog?.contains(field) || !field.matches('input, textarea, select')) return

    const visible = dialog.getBoundingClientRect()
    const control = field.getBoundingClientRect()
    if (control.top < visible.top) dialog.scrollTop += control.top - visible.top - 12
    else if (control.bottom > visible.bottom) dialog.scrollTop += control.bottom - visible.bottom + 12
  }

  function render() {
    const previousMain = layout.querySelector('.combined-main')
    const scrollTop = layout.dataset.page === view.value ? previousMain?.scrollTop : 0
    const checkedGroceries = layout.querySelector('[data-checked-groceries]')
    if (checkedGroceries) state.checkedGroceriesOpen = checkedGroceries.open
    const active = view.value
    refreshUsage()
    app.lang = locale()
    document.documentElement.lang = locale()
    document.title = t('À table') + ' · ' + t('Planificateur')
    layout.dataset.page = active
    applyAppearance()
    const lastSync = Number.isFinite(offlineCopy?.savedAt) ? '<br>' + ui('Dernière synchronisation') + ' · ' +
      esc(new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short'}).format(offlineCopy.savedAt)) : ''
    const offlineMessage = offlineCopy ? `<p class="combined-note" role="status">${ui('Hors ligne · Synchronisation au retour du réseau')}${lastSync}</p>` : ''
    const tabs = offlineCopy?.shoppingOnly ? [['Épicerie','groceries','shopping-basket']] :
      [['Planifier','today','calendar-days'],['Recettes','library','book-open'],['Épicerie','groceries','shopping-basket']]
    const headerActions = (offlineCopy ? button('Réessayer','retry-load',{icon:'retry'}) : '') +
      (offlineCopy?.shoppingOnly ? '' : go('Paramètres','settings',{icon:'settings',pressed:active === 'settings'}))
    layout.innerHTML = `<header class="combined-header"><span class="combined-brand">${icon('utensils')} ${ui('À table')}</span>${row(headerActions)}</header>
    <div class="combined-main">${offlineMessage}${screens[active]()}${mealPlannerPopup()}${weekPicker()}${conflictDialog()}${state.note ? `<p class="combined-status" role="status">${ui(state.note)}</p>` : ''}</div>
    <nav class="combined-nav" aria-label="${ui('Navigation principale')}">${tabs.map(([label,key,symbol]) =>
      button(label,key === 'today' ? 'open-planner' : 'go:' + key,{icon:symbol,plain:true,pressed:navTrack[active] === key})).join('')}</nav>`
    layout.querySelector('.combined-main').scrollTop = scrollTop ?? 0
    const pickAll = layout.querySelector('[data-pick-all]')
    if (pickAll) pickAll.indeterminate = state.picked.size > 0 && !pickAll.checked
    const ingredientDialog = layout.querySelector('[data-ingredient-popup]')
    const groceryDialog = layout.querySelector('[data-grocery-popup]')
    const planDialog = layout.querySelector('[data-plan-popup]')
    const pickerDialog = layout.querySelector('[data-week-picker]')
    const replacementDialog = layout.querySelector('[data-recipe-replacement]')
    const conflict = layout.querySelector('[data-sync-conflict]')
    if (ingredientDialog) {
      ingredientDialog.addEventListener('cancel',event => { event.preventDefault(); closeIngredient(state.ingredientEdit.index) })
      ingredientDialog.showModal()
    }
    if (groceryDialog) {
      groceryDialog.addEventListener('cancel',event => { event.preventDefault(); closeGrocery() })
      groceryDialog.showModal()
    }
    if (planDialog) {
      planDialog.addEventListener('cancel',event => { event.preventDefault(); closePlan() })
      planDialog.showModal()
    }
    if (pickerDialog) {
      pickerDialog.addEventListener('cancel',event => { event.preventDefault(); closeWeekPicker() })
      pickerDialog.showModal()
    }
    if (replacementDialog) {
      replacementDialog.addEventListener('cancel',event => { event.preventDefault(); renameRecipe() })
      replacementDialog.showModal()
    }
    if (conflict) {
      conflict.addEventListener('cancel',event => { event.preventDefault(); syncConflicts = []; render() })
      conflict.showModal()
    }
    sync?.schedule()
  }

  function showPage(key) {
    view.value = key
    state.note = ''
    state.ingredientEdit = null
    state.groceryEditor = false
    state.pendingSectionItem = null
    state.mealPlan = null
    state.weekPicker = null
    state.replacement = null
    if (!['library','recipe','editor'].includes(key)) state.planTarget = null
    render()
  }

  function describePage(key,id) {
    const planTarget = ['library','recipe','editor'].includes(key) ? state.planTarget : null
    return {id,key,planTarget,week:state.week,recipeId:currentRecipe()?.id,creating:key === 'editor' && state.creating}
  }

  function rememberPage() {
    const {id,key} = activePage
    const draft = key === 'editor' ? Object.fromEntries(editorDraftFields.map(field => [field,state[field]])) : undefined
    const picked = key === 'pick' ? [...state.picked] : undefined
    pageMemory.set(id,{draft,picked,scrollTop:layout.querySelector('.combined-main')?.scrollTop})
  }

  function armPageHistory(event) {
    if (!event.isTrusted || activePage || (!sync && !offlineCopy)) return
    // Safari can skip history entries added before the first user interaction.
    const canLeave = window.history.state?.mealPlannerExit ?? (window.history.length > 1)
    window.history.replaceState({...window.history.state,mealPlannerExit:canLeave},'')
    activePage = describePage(view.value,makeId())
    window.history.pushState({mealPlannerPage:activePage},'')
  }

  function navigate(key,record = true) {
    if (activePage) {
      const push = record && (key !== activePage.key || (key === 'recipe' && currentRecipe()?.id !== activePage.recipeId))
      if (push) rememberPage()
      else pageMemory.delete(activePage.id)
      activePage = describePage(key,push ? makeId() : activePage.id)
      if (push) window.history.pushState({mealPlannerPage:activePage},'')
      else window.history.replaceState({mealPlannerPage:activePage},'')
    }
    showPage(key)
  }

  function restorePage(page) {
    const memory = pageMemory.get(page.id)
    const index = recipes.findIndex(item => item.id === page.recipeId)
    const needsRecipe = ['recipe','pick'].includes(page.key) || (page.key === 'editor' && !page.creating)
    let key = needsRecipe && index < 0 ? 'library' : page.key
    if (key === 'pick' && !recipes[index].ingredients.length) key = 'recipe'
    if (offlineCopy?.shoppingOnly) key = 'groceries'
    activePage = {...page,key}
    if (index >= 0) state.recipe = index
    setPlannerWeek(startOfWeek(page.week))
    state.planTarget = offlineCopy?.shoppingOnly ? null : page.planTarget
    if (key === 'editor') {
      resetEditor(page.creating)
      if (memory?.draft) Object.assign(state,memory.draft)
    }
    if (key === 'pick') {
      if (memory?.picked) state.picked = new Set(memory.picked.filter(index => index < currentRecipe().ingredients.length))
      else selectIngredients()
    }
    showPage(key)
    if (memory?.scrollTop !== undefined) layout.querySelector('.combined-main').scrollTop = memory.scrollTop
    else if (key === 'today') revealPlannerDate(state.week === todayWeek() ? todayDate : state.week)
  }

  listen(root,'click',armPageHistory,{capture:true})
  listen(root,'pointerup',armPageHistory,{capture:true})
  listen(root,'touchend',armPageHistory,{capture:true,passive:true})
  listen(root,'keydown',armPageHistory,{capture:true})
  listen(window,'popstate',event => {
    if ((!sync && !offlineCopy) || !activePage) return
    const page = event.state?.mealPlannerPage
    if (page?.id === activePage.id) return
    if (page) {
      rememberPage()
      restorePage(page)
    } else if (typeof event.state?.mealPlannerExit === 'boolean') {
      if (event.state.mealPlannerExit && window.confirm(t('Quitter À table?'))) window.history.back()
      else window.history.forward()
    }
  })

  function revealPlannerDate(date) {
    const section = layout.querySelector('[data-planner-date="' + date + '"]')
    if (!section) return
    requestAnimationFrame(() => {
      if (!held && section.isConnected) section.scrollIntoView({block:'start',inline:'nearest'})
    })
  }

  function openPlannerWeek(week,day,record = true) {
    setPlannerWeek(week)
    state.grocery = null
    navigate('today',record)
    if (day !== undefined) revealPlannerDate(day)
  }

  function setPlannerWeek(week) {
    const changed = week !== state.week
    state.week = week
    if (changed) {
      state.checkedSteps.clear()
      saveCookingChecklist()
    }
  }

  function saveCookingChecklist() {
    try {
      const steps = [...state.checkedSteps].map(([recipe,entries]) => [recipes[recipe].id,[...entries]])
      localStorage.setItem(cookingStorageKey,JSON.stringify({week:isoDay(state.week),steps}))
    } catch { /* The checklist remains available for this session. */ }
  }

  function openSelectedPlanner() {
    const week = state.week
    openPlannerWeek(week,week === todayWeek() ? todayDate : week)
  }

  function closeWeekPicker() {
    const {scope} = state.weekPicker
    state.weekPicker = null
    render()
    layout.querySelector('[data-act="week-date:' + scope + '"]')?.focus()
  }

  function chooseSchedulingWeek(week,day = state.mealPlan.day) {
    state.mealPlan.week = week
    state.mealPlan.day = day
    state.mealPlan.replace = false
    render()
  }

  function resetEditor(creating) {
    state.creating = creating
    state.previewMarkdown = false
    for (const field of editorDraftFields) if (!['creating','previewMarkdown'].includes(field)) delete state[field]
  }

  function startEditor(creating) {
    resetEditor(creating)
    navigate('editor')
  }

  function renameRecipe() {
    state.replacement = null
    state.note = 'Une recette porte déjà ce nom. Choisissez un autre nom.'
    render()
    const field = layout.querySelector('[data-field="recipeName"]')
    field?.focus()
    field?.select()
  }

  function deleteCurrentRecipe() {
    if (!window.confirm(t('Supprimer définitivement cette recette? Les repas liés seront retirés du planificateur.'))) return

    const index = state.recipe
    const id = currentRecipe().id
    for (const entries of mealsByDate.values()) {
      for (const [type,meal] of Object.entries(entries)) {
        if (meal.recipe === index) delete entries[type]
        else if (meal.recipe > index) meal.recipe--
      }
    }
    for (const groceries of groceriesByWeek.values()) {
      for (const item of groceries) if (item.recipeId === id) delete item.recipeId
    }
    state.checkedSteps.delete(index)
    state.checkedSteps = new Map([...state.checkedSteps].map(([recipe,steps]) => [recipe > index ? recipe - 1 : recipe,steps]))
    recipes.splice(index,1)
    state.recipe = Math.min(index,Math.max(0,recipes.length - 1))
    saveCookingChecklist()
    navigate('library',false)
  }

  function saveCurrentRecipe(replaceId) {
    const source = editorMarkdown()
    const recipeName = editorRecipeName(source).trim()
    if (!recipeName) { state.note = 'Saisissez un nom.'; return render() }
    const item = state.creating ? emptyRecipe(recipeName) : currentRecipe()
    const url = (state.recipeUrl ?? item.url).trim()
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) { state.note = 'Le lien doit commencer par https:// ou http://.'; return render() }
    const duplicate = recipes.findIndex((recipe,index) => (state.creating || index !== state.recipe) && recipe.name === recipeName)
    const existing = recipes[duplicate]
    if (existing && !state.creating) return renameRecipe()
    if (existing && existing.id !== replaceId) {
      state.replacement = existing
      return render()
    }
    const previous = existing ?? (state.creating ? null : item)
    const index = existing ? duplicate : state.recipe
    if (previous && splitRecipeMarkdown(previous.markdown).preparation !== splitRecipeMarkdown(source).preparation) {
      state.checkedSteps.delete(index)
      saveCookingChecklist()
    }
    const ingredients = editorIngredients(source)
    item.name = recipeName
    item.url = url
    item.notes = state.recipeNotes ?? item.notes
    item.yield = state.recipeYield ?? item.yield
    const title = markdownRecipeTitle(source)
    if (!title && state.creating) item.markdown = '# ' + recipeName + (source ? '\n\n' + source : '')
    else if (title && state.recipeName !== undefined && recipeName !== title.name) item.markdown = '# ' + recipeName + source.slice(title.end)
    else item.markdown = source
    item.ingredients = ingredients.filter(({name}) => name.trim()).map(({name,amount,unit,pantry,line,group,preparation}) =>
      [name.trim(),ingredientQuantity({amount,unit}),pantry,line !== undefined,group,preparation])
    saveRecipeChip('types')
    saveRecipeChip('tags')
    const chips = draftRecipeChips()
    item.types = chips.types
    item.tags = chips.tags
    if (state.creating) {
      if (existing) {
        item.id = existing.id
        item.favorite = existing.favorite
        recipes[duplicate] = item
        state.recipe = duplicate
      } else {
        state.recipe = recipes.length
        recipes.push(item)
      }
      if (state.planTarget) {
        const {day,type,week} = state.planTarget
        plan(week)[day][type] = {recipe:state.recipe}
        return openPlannerWeek(week,week + day,false)
      }
    }
    if (!state.creating && activePage?.key === 'editor') {
      resetEditor(false)
      sync?.schedule()
      return window.history.back()
    }
    return navigate('recipe',false)
  }

  function saveRecipeChip(kind) {
    const items = draftRecipeChips()[kind]
    const field = kind === 'types' ? 'recipeTypeInput' : 'recipeTagInput'
    const entries = (state[field] || '').split(',').map(label => label.trim()).filter(Boolean)
    const same = (left,right) => left.localeCompare(right,'fr-CA',{sensitivity:'base'}) === 0
    for (let label of entries) {
      if (kind === 'types') {
        const existing = recipeTypeOptions.find(type => same(type,label))
        if (existing) label = existing
        else recipeTypeOptions.push(label)
      }
      if (!items.some(existing => same(existing,label))) items.push(label)
    }
    state[field] = ''
  }

  function selectIngredients() {
    state.picked = new Set(currentRecipe().ingredients.flatMap((ingredient,index) => ingredient[2] ? [] : [index]))
  }

  function closeIngredient(index) {
    state.ingredientEdit = null
    render()
    const selector = index === null ? '[data-act="add-ingredient"]' : '[data-act="edit-ingredient:' + index + '"]'
    layout.querySelector(selector)?.focus()
  }

  function closeGrocery() {
    const item = state.pendingSectionItem
    const editIndex = state.groceryEditIndex
    state.groceryEditor = false
    state.groceryEditIndex = undefined
    state.pendingSectionItem = null
    state.newItem = ''
    state.groceryQuantity = ''
    state.newSection = ''
    render()
    const trigger = item ? 'tick-grocery:' + groceryItems().indexOf(item) : editIndex === undefined ? 'add-grocery' : 'grocery:' + editIndex
    layout.querySelector('[data-act="' + trigger + '"]')?.focus()
  }

  function closePlan() {
    const {day,recipe,existingType} = state.mealPlan
    state.mealPlan = null
    render()
    const trigger = existingType ? '[data-hold-meal="' + day + ':' + existingType + '"] button' :
      '[data-act="' + (recipe === undefined ? 'plan-meal:' + day : 'schedule-recipe:' + recipe) + '"]'
    layout.querySelector(trigger)?.focus({preventScroll:true})
  }

  function assignSection(item,section,anchor,after = false) {
    const key = groceryKey(item.name)
    const previousOrder = groceryOrder(preferredSection(item.name,item.aisle))
    const oldIndex = previousOrder.indexOf(key)
    if (oldIndex >= 0) previousOrder.splice(oldIndex,1)
    const order = groceryOrder(section)
    const duplicate = order.indexOf(key)
    if (duplicate >= 0) order.splice(duplicate,1)
    const position = anchor ? order.indexOf(groceryKey(anchor.name)) : -1
    order.splice(position < 0 ? order.length : position + Number(after),0,key)
    item.aisle = section
    groceryPreferences.set(key,section)
  }

  let held = null
  let suppressClickUntil = 0

  function openMealActions(day,type) {
    const meal = plan()[day][type]
    state.mealPlan = {day:Number(day),existingType:type,note:meal.note || '',textKind:meal.kind,text:meal.name || ''}
    render()
  }

  function startHold(target,x,y,id) {
    if (held || target.closest('[data-act^="grocery:"]')) return
    const source = target.closest('[data-grocery-drag],[data-drag-section],[data-hold-meal],[data-act="week-date:planner"]')
    if (!source) return
    let kind = 'week'
    if (source.dataset.holdMeal) kind = 'meal'
    else if (source.dataset.groceryDrag !== undefined) kind = 'item'
    else if (source.dataset.dragSection !== undefined) kind = 'section'
    const gesture = {id,kind,source,x,y,lastY:y,active:false,moved:false,target:null}
    held = gesture
    gesture.timer = setTimeout(() => {
      gesture.active = true
      suppressClickUntil = Date.now() + 350
      if (kind === 'week') return
      root.dataset.dragKind = kind
      source.dataset.dragging = ''
      const zone = kind === 'item' && layout.querySelector('[data-drop-new]')
      if (zone) source.after(zone)
    },440)
  }

  function dropTarget(gesture,x,y) {
    const {kind,source} = gesture
    const hit = document.elementFromPoint(x,y)
    if (!hit || !root.contains(hit)) return null
    if (kind === 'meal') {
      const node = hit.closest('[data-meal-drop]')
      if (node) return {node,edge:'inside',slot:node.dataset.mealDrop}
      const day = hit.closest('[data-empty-meal-day]')
      if (!day) return null
      const [,type] = source.dataset.holdMeal.split(':')
      return {node:day,edge:'inside',slot:day.dataset.emptyMealDay + ':' + type}
    }
    const newSection = kind === 'item' && hit.closest('[data-drop-new]')
    if (newSection) return {node:newSection,edge:'inside',newSection:true}
    const group = hit.closest('[data-drop-section]')
    if (!group) return null
    const item = kind === 'item' && hit.closest('[data-grocery-drag]')
    const node = item || (kind === 'section' ? group : group.querySelector('[data-drag-section]'))
    const {top,height} = node.getBoundingClientRect()
    const edge = item || kind === 'section' ? (y < top + height / 2 ? 'before' : 'after') : 'inside'
    return {node,edge,section:group.dataset.dropSection,index:item ? Number(item.dataset.groceryDrag) : null}
  }

  function moveHold(x,y,id,event) {
    const gesture = held
    if (!gesture || gesture.id !== id) return
    if (!gesture.active || gesture.kind === 'week') {
      if (Math.hypot(x - gesture.x,y - gesture.y) > 10) endHold(id)
      return
    }
    if (event.cancelable) event.preventDefault()
    const direction = Math.sign(y - gesture.lastY)
    gesture.lastY = y
    if (!gesture.moved && Math.hypot(x - gesture.x,y - gesture.y) <= 10) return
    gesture.moved = true
    const scroll = layout.querySelector('.combined-main')
    if (gesture.kind === 'meal' && root.dataset.mealTargets === undefined && Math.abs(y - gesture.y) > 10) {
      const top = gesture.source.getBoundingClientRect().top
      root.dataset.mealTargets = ''
      if (scroll) scroll.scrollTop += gesture.source.getBoundingClientRect().top - top
    }
    if (scroll && scroll.scrollHeight > scroll.clientHeight) {
      const bounds = scroll.getBoundingClientRect()
      if (direction < 0 && y < bounds.top + 58) scroll.scrollTop -= 16
      if (direction > 0 && y > bounds.bottom - 48) scroll.scrollTop += 16
    }
    if (gesture.target) delete gesture.target.node.dataset.dropEdge
    gesture.target = dropTarget(gesture,x,y)
    if (gesture.target) gesture.target.node.dataset.dropEdge = gesture.target.edge
  }

  function applyDrop(gesture,target) {
    if (gesture.kind === 'meal') {
      if (gesture.source.dataset.holdMeal === target.slot) return
      const [fromDay,fromType] = gesture.source.dataset.holdMeal.split(':')
      const [toDay,toType] = target.slot.split(':')
      const mealsByDay = plan()
      const moved = mealsByDay[fromDay][fromType]
      const displaced = mealsByDay[toDay][toType]
      mealsByDay[toDay][toType] = moved
      if (name(displaced)) mealsByDay[fromDay][fromType] = displaced
      else delete mealsByDay[fromDay][fromType]
    } else if (gesture.kind === 'section') {
      const section = gesture.source.dataset.dragSection
      if (section === target.section) return
      grocerySections.splice(grocerySections.indexOf(section),1)
      grocerySections.splice(grocerySections.indexOf(target.section) + Number(target.edge === 'after'),0,section)
    } else {
      const list = groceryItems()
      const index = Number(gesture.source.dataset.groceryDrag)
      const item = list[index]
      if (target.newSection) {
        state.pendingSectionItem = item
        state.groceryEditor = 'section'
        state.newSection = ''
        render()
        return layout.querySelector('[data-field="newSection"]')?.focus()
      }
      if (index === target.index) return
      const anchor = target.index === null ? null : list[target.index]
      assignSection(item,target.section,anchor,target.edge === 'after')
      state.grocery = null
    }
    render()
  }

  function endHold(id,x,y) {
    const gesture = held
    if (!gesture || gesture.id !== id) return
    held = null
    clearTimeout(gesture.timer)
    if (!gesture.active) return
    suppressClickUntil = Date.now() + 350
    const moved = gesture.moved || (x !== undefined && Math.hypot(x - gesture.x,y - gesture.y) > 10)
    if (gesture.kind === 'week') {
      if (x !== undefined && !moved && gesture.source.isConnected) openPlannerWeek(todayWeek(),todayDate)
      return
    }
    const target = x === undefined || !moved ? null : dropTarget(gesture,x,y)
    const day = root.dataset.mealTargets === undefined ? null : (target?.node ?? gesture.source).closest('[data-planner-date]')
    const top = day?.getBoundingClientRect().top
    delete root.dataset.dragKind
    delete root.dataset.mealTargets
    delete gesture.source.dataset.dragging
    if (gesture.target) delete gesture.target.node.dataset.dropEdge
    if (gesture.kind === 'meal' && x !== undefined && !moved) openMealActions(...gesture.source.dataset.holdMeal.split(':'))
    else if (target) applyDrop(gesture,target)
    if (day) {
      const anchor = layout.querySelector('[data-planner-date="' + day.dataset.plannerDate + '"]')
      if (anchor) layout.querySelector('.combined-main').scrollTop += anchor.getBoundingClientRect().top - top
    }
  }

  function formatMarkdown(kind) {
    const field = layout.querySelector('[data-field="draftMarkdown"]')
    if (!field) return
    let start = field.selectionStart
    let end = field.selectionEnd
    const original = field.value
    const selected = original.slice(start,end)
    const inline = {bold:['**','**','texte en gras'],italic:['*','*','texte en italique'],code:['\x60','\x60','code']}
    let replacement
    let selectStart
    let selectEnd
    if (inline[kind]) {
      const [before,after,placeholder] = inline[kind]
      if (selected && original.slice(start - before.length,start) === before && original.slice(end,end + after.length) === after) {
        start -= before.length
        end += after.length
        replacement = selected
        selectStart = start
      } else {
        replacement = before + (selected || placeholder) + after
        selectStart = start + before.length
      }
      selectEnd = selectStart + (selected || placeholder).length
    } else if (kind === 'link') {
      const url = 'https://exemple.ca'
      replacement = '[' + (selected || 'texte du lien') + '](' + url + ')'
      selectEnd = start + replacement.length - 1
      selectStart = selectEnd - url.length
    } else {
      const following = original.indexOf('\n',end)
      start = start === 0 ? 0 : original.lastIndexOf('\n',start - 1) + 1
      end = kind === 'rule' ? start : following < 0 ? original.length : following
      const content = original.slice(start,end).split('\n').filter(Boolean).map(line => line.replace(/^(?:#{1,6}|[-*]|\d+\.|>) +/,''))
      const decorated = kind === 'rule' ? '---' : (content.length ? content : [kind === 'heading' ? 'Titre' : 'Texte']).map((line,index) =>
        ({ heading:'## ',bullets:'- ',numbered:index + 1 + '. ',quote:'> ' })[kind] + line).join('\n')
      const leading = start > 0 && original[start - 2] !== '\n' ? '\n' : ''
      const trailing = original.length > end && !original.slice(end).startsWith('\n\n') ? (original[end] === '\n' ? '\n' : '\n\n') : ''
      replacement = leading + decorated + trailing
      selectStart = !content.length && kind !== 'rule' ? start + leading.length + decorated.indexOf(' ') + 1 : start + replacement.length
      selectEnd = !content.length && kind !== 'rule' ? start + leading.length + decorated.length : selectStart
    }
    field.setRangeText(replacement,start,end)
    updateMarkdownDraft(field.value)
    field.focus()
    field.setSelectionRange(selectStart,selectEnd)
  }

  listen(root,'pointerdown', event => {
    if (event.target.closest('[data-act^="format:"]')) event.preventDefault()
    if (event.pointerType !== 'touch' && event.button === 0) {
      suppressClickUntil = 0
      startHold(event.target,event.clientX,event.clientY,event.pointerId)
    }
  })
  listen(document,'pointermove',event => moveHold(event.clientX,event.clientY,event.pointerId,event))
  listen(document,'pointerup',event => endHold(event.pointerId,event.clientX,event.clientY))
  listen(document,'pointercancel',event => endHold(event.pointerId))
  listen(root,'touchstart',event => {
    if (event.touches.length !== 1) return
    suppressClickUntil = 0
    const touch = event.changedTouches[0]
    startHold(event.target,touch.clientX,touch.clientY,'touch:' + touch.identifier)
  },{passive:true})
  listen(root,'touchmove',event => {
    for (const touch of Array.from(event.changedTouches)) moveHold(touch.clientX,touch.clientY,'touch:' + touch.identifier,event)
  },{passive:false})
  listen(root,'touchend',event => {
    for (const touch of Array.from(event.changedTouches)) endHold('touch:' + touch.identifier,touch.clientX,touch.clientY)
  })
  listen(root,'touchcancel',event => {
    for (const touch of Array.from(event.changedTouches)) endHold('touch:' + touch.identifier)
  })
  listen(root,'contextmenu',event => {
    if (event.target.closest('[data-grocery-drag],[data-drag-section],[data-hold-meal],[data-act="week-date:planner"]')) event.preventDefault()
  })
  listen(root,'keydown',event => {
    if (event.key === 'Escape' && held) endHold(held.id)
    const field = event.target.dataset.field
    if (event.key === 'Enter' && ['recipeTagInput','recipeTypeInput'].includes(field)) {
      event.preventDefault()
      saveRecipeChip(field === 'recipeTypeInput' ? 'types' : 'tags')
      render()
      layout.querySelector('[data-field="' + field + '"]')?.focus()
      return
    }
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    const source = event.target.closest('[data-hold-meal]')
    if (!source) return
    event.preventDefault()
    openMealActions(...source.dataset.holdMeal.split(':'))
  })
  listen(root,'click',event => {
    if (Date.now() >= suppressClickUntil || event.detail === 0) return
    event.preventDefault()
    event.stopImmediatePropagation()
    suppressClickUntil = 0
  },{ capture: true })

  listen(root,'click', event => {
    const control = event.target.closest('[data-act]')
    if (!control) return
    const [action,value,extra] = control.dataset.act.split(':')
    state.note = ''
    if (action === 'retry-load') return void (sync ? sync.retry() : boot())
    if (action === 'retry-sync') return void sync?.retry()
    if (action === 'resolve-sync') {
      const conflicts = syncConflicts
      syncConflicts = []
      render()
      return void sync.resolve(conflicts,value === 'local')
    }
    if (action === 'print-week') return window.print()
    if (action === 'go') return navigate(value)
    if (action === 'open-planner') return openSelectedPlanner()
    if (action === 'week-current') {
      state.weekPicker = null
      if (value === 'planner') {
        openPlannerWeek(todayWeek(),todayDate)
        return layout.querySelector('[data-act="week-date:planner"]')?.focus({preventScroll:true})
      }
      chooseSchedulingWeek(todayWeek(),todayDate - todayWeek())
      return layout.querySelector('[data-act="week-date:schedule"]')?.focus()
    }
    if (action === 'week-date') {
      const date = value === 'planner' ? (state.week === todayWeek() ? todayDate : state.week) : state.mealPlan.week + state.mealPlan.day
      state.weekPicker = {scope:value,month:monthStart(date)}
      render()
      return layout.querySelector('[data-act="pick-week-date:' + date + '"]')?.focus()
    }
    if (action === 'close-week-picker') return closeWeekPicker()
    if (action === 'picker-month') {
      state.weekPicker.month = monthStart(state.weekPicker.month,Number(value))
      render()
      return layout.querySelector('[data-act="picker-month:' + value + '"]')?.focus()
    }
    if (action === 'pick-week-date') {
      const {scope} = state.weekPicker
      const date = Number(value)
      state.weekPicker = null
      const week = startOfWeek(date)
      if (scope === 'planner') {
        openPlannerWeek(week,date)
        return layout.querySelector('[data-act="week-date:planner"]')?.focus({preventScroll:true})
      }
      chooseSchedulingWeek(week,date - week)
      layout.querySelector('[data-plan-part="day"]')?.focus()
      return
    }
    if (action === 'schedule-week') {
      chooseSchedulingWeek(state.mealPlan.week + Number(value))
      return layout.querySelector('[data-act="schedule-week:' + value + '"]')?.focus()
    }
    if (action === 'plan-meal') {
      const day = Number(value)
      const type = ['Souper','Dîner','Déjeuner'].find(slot => !name(plan()[day][slot]))
      if (!type) return
      state.mealPlan = {day,type,week:state.week,leftover:''}
      return render()
    }
    if (action === 'browse-plan-recipes' || action === 'create-plan-recipe') {
      const {day,type,week} = state.mealPlan
      state.planTarget = {day,type,week}
      if (action === 'create-plan-recipe') return startEditor(true)
      state.query = ''
      state.typeFilter = 'Tous les types'
      state.tagFilter = ''
      state.ingredientFilter = ''
      state.showArchivedRecipes = false
      return navigate('library')
    }
    if (action === 'show-plan-leftovers') {
      state.mealPlan.showLeftovers = true
      delete state.mealPlan.textKind
      render()
      return layout.querySelector('[data-plan-part="leftover"]')?.focus()
    }
    if (action === 'plan-text') {
      const draft = state.mealPlan
      if (draft.textKind !== value) draft.text = ''
      draft.textKind = value
      draft.showLeftovers = false
      render()
      return layout.querySelector('[data-plan-part="text"]')?.focus()
    }
    if (action === 'open-text-meal') return openMealActions(value,extra)
    if (action === 'select-plan-recipe' || action === 'schedule-recipe') {
      const target = state.planTarget ?? {day:state.week === todayWeek() ? todayDate - state.week : 0,type:'Souper',week:state.week}
      const recipe = Number(value)
      if (action === 'select-plan-recipe') {
        const {week,day,type} = target
        const meals = plan(week)[day]
        if (!name(meals[type])) {
          meals[type] = {recipe}
          return openPlannerWeek(week,week + day,false)
        }
      }
      state.mealPlan = {...target,recipe,replace:false}
      return render()
    }
    if (action === 'close-plan') return closePlan()
    if (action === 'delete-held-meal') {
      const {day,existingType} = state.mealPlan
      delete plan()[day][existingType]
      return closePlan()
    }
    if (action === 'save-meal-note') {
      const {day,existingType,note,textKind} = state.mealPlan
      const meal = plan()[day][existingType]
      if (textKind) {
        const text = validatedMealText(state.mealPlan)
        if (text === null) return
        meal.name = text
      }
      if (note.trim()) meal.note = note.trim()
      else delete meal.note
      return closePlan()
    }
    if (action === 'save-plan') {
      const {day,type,week,recipe,leftover,replace,textKind} = state.mealPlan
      const meals = plan(week)[day]
      if (name(meals[type]) && !replace) return
      if (textKind) {
        const text = validatedMealText(state.mealPlan)
        if (text === null) return
        meals[type] = {kind:textKind,name:text}
        return closePlan()
      }
      const source = mealSources(day,week).find(item => item.id === leftover)?.meal
      const meal = recipe !== undefined ? {recipe} : source ? {name:'Restes · ' + name(source),recipe:source.recipe,leftover:true} : null
      if (!meal) return layout.querySelector('[data-plan-part="leftover"]')?.reportValidity()
      meals[type] = meal
      if (recipe !== undefined) return openPlannerWeek(week,week + day)
      return closePlan()
    }
    if (action === 'recipe') {
      state.recipe = Number(value)
      selectIngredients()
      return navigate('recipe')
    }
    if (action === 'new-recipe' || action === 'edit-recipe') return startEditor(action === 'new-recipe')
    if (action === 'favorite-recipe') {
      currentRecipe().favorite = !currentRecipe().favorite
      return render()
    }
    if (action === 'archive-recipe') {
      const recipe = currentRecipe()
      if (!recipe.archived && !window.confirm(t('Archiver cette recette?'))) return
      recipe.archived = !recipe.archived
      return navigate('library',false)
    }
    if (action === 'delete-recipe') return deleteCurrentRecipe()
    if (action === 'rename-recipe') return renameRecipe()
    if (action === 'replace-recipe') return saveCurrentRecipe(state.replacement?.id)
    if (action === 'toggle-markdown-options') {
      state.markdownOptionsOpen = !state.markdownOptionsOpen
      render()
      return layout.querySelector('[data-act="toggle-markdown-options"]')?.focus()
    }
    if (action === 'show-recipe-tag') {
      state.addingRecipeTag = !state.addingRecipeTag
      render()
      if (state.addingRecipeTag) layout.querySelector('[data-act="toggle-recipe-type:0"]')?.focus()
      return
    }
    if (action === 'toggle-recipe-type') {
      const {types} = draftRecipeChips()
      const type = recipeTypeOptions[Number(value)]
      const selected = types.indexOf(type)
      if (selected < 0) types.push(type)
      else types.splice(selected,1)
      render()
      return layout.querySelector('[data-act="toggle-recipe-type:' + value + '"]')?.focus()
    }
    if (action === 'add-recipe-chip') {
      saveRecipeChip(value)
      render()
      return layout.querySelector(value === 'types' ? '[data-field="recipeTypeInput"]' : '[data-field="recipeTagInput"]')?.focus()
    }
    if (action === 'remove-recipe-chip') {
      draftRecipeChips()[value].splice(Number(extra),1)
      render()
      return layout.querySelector('[data-act="show-recipe-tag"]')?.focus()
    }
    if (action === 'start-pick') {
      selectIngredients()
      return navigate('pick')
    }
    if (action === 'finish-pick') {
      const list = groceryItems()
      for (const index of state.picked) {
        const [name,quantity,pantry] = currentRecipe().ingredients[index]
        const existing = list.find(item => !item.done && groceryKey(item.name) === groceryKey(name))
        if (existing) {
          existing.quantity = [existing.quantity,quantity].filter(Boolean).join(' + ')
        } else {
          const item = {id:makeId(),name,quantity,aisle:preferredSection(name,pantry ? 'Garde-manger' : 'Autres'),recipeId:currentRecipe().id,ingredientId:ingredientIds.get(groceryKey(name))}
          list.push(item)
          rememberGrocery(item)
        }
      }
      return navigate('groceries',false)
    }
    if (action === 'add-grocery') {
      state.groceryEditor = 'item'
      state.groceryEditIndex = undefined
      state.newItem = ''
      state.groceryQuantity = ''
      render()
      return layout.querySelector('[data-field="newItem"]')?.focus()
    }
    if (action === 'edit-grocery') {
      state.groceryEditor = 'edit'
      state.groceryEditIndex = Number(value)
      state.groceryQuantity = groceryItems()[state.groceryEditIndex].quantity
      render()
      return layout.querySelector('[data-field="groceryQuantity"]')?.focus()
    }
    if (action === 'delete-grocery') {
      groceryItems().splice(Number(value),1)
      state.grocery = null
      return render()
    }
    if (action === 'suggest-grocery') {
      state.newItem = [...groceryCatalog.values()][Number(value)].name
      layout.querySelector('[data-field="newItem"]').value = state.newItem
      layout.querySelector('[data-grocery-suggestions]').innerHTML = ''
      return layout.querySelector('[data-field="groceryQuantity"]')?.focus()
    }
    if (action === 'close-grocery') return closeGrocery()
    if (action === 'save-grocery') {
      const quantity = state.groceryQuantity.trim()
      if (state.groceryEditor === 'edit') {
        groceryItems()[state.groceryEditIndex].quantity = quantity
      } else {
        const name = state.newItem.trim()
        if (!name) return layout.querySelector('[data-field="newItem"]')?.focus()
        addGrocery(name,quantity)
      }
      return closeGrocery()
    }
    if (action === 'save-grocery-section') {
      const name = state.newSection?.trim()
      if (!name || grocerySections.some(section => normalize(section) === normalize(name))) {
        const field = layout.querySelector('[data-field="newSection"]')
        field.setCustomValidity(t(name ? 'Cette section existe déjà.' : 'Indiquez un nom de section.'))
        field.reportValidity()
        return
      }
      grocerySections.push(name)
      assignSection(state.pendingSectionItem,name)
      return closeGrocery()
    }
    if (action === 'tick-grocery') {
      const item = groceryItems()[Number(value)]
      item.done = !item.done
      return render()
    }
    if (action === 'toggle-markdown') {
      const field = layout.querySelector('[data-field="draftMarkdown"]')
      if (field) state.markdownSelection = [field.selectionStart,field.selectionEnd]
      state.previewMarkdown = !state.previewMarkdown
      render()
      const current = layout.querySelector(state.previewMarkdown ? '[data-act="toggle-markdown"]' : '[data-field="draftMarkdown"]')
      current?.focus()
      if (!state.previewMarkdown && state.markdownSelection) current?.setSelectionRange(...state.markdownSelection)
      return
    }
    if (action === 'format') return formatMarkdown(value)
    if (action === 'insert-recipe-template') return insertRecipeTemplate()
    if (action === 'add-ingredient') {
      state.ingredientEdit = {index:null,name:'',amount:'',unit:''}
      return render()
    }
    if (action === 'known') {
      state.ingredientEdit.name = value
      layout.querySelector('[data-ingredient-part="name"]').value = value
      layout.querySelector('[data-suggestions]').innerHTML = ''
      return layout.querySelector('[data-ingredient-part="amount"]')?.focus()
    }
    if (action === 'edit-ingredient') {
      const index = Number(value)
      state.ingredientEdit = {index,...editorIngredients()[index]}
      return render()
    }
    if (action === 'close-ingredient') return closeIngredient(state.ingredientEdit.index)
    if (action === 'save-ingredient') {
      const {index,name,amount,unit,customUnit,pantry,line,manualIndex,group,preparation} = state.ingredientEdit
      if (!name.trim()) {
        const field = layout.querySelector('[data-ingredient-part="name"]')
        field.value = ''
        field.reportValidity()
        return
      }
      let selectedUnit = unit
      if (unit === '__custom__') {
        if (!customUnit?.trim()) {
          const field = layout.querySelector('[data-ingredient-part="customUnit"]')
          field.value = ''
          field.reportValidity()
          return
        }
        selectedUnit = units.find(option => option.toLocaleLowerCase('fr-CA') === customUnit.trim().toLocaleLowerCase('fr-CA')) || customUnit.trim()
        if (!units.includes(selectedUnit)) units.push(selectedUnit)
      }
      const ingredient = {name:name.trim(),amount,unit:selectedUnit,pantry,group:group?.trim() || null,preparation:preparation?.trim() || null}
      if (line !== undefined) {
        writeMarkdownIngredient(line,ingredient)
        return closeIngredient(index)
      }
      const ingredients = ingredientDraft()
      const savedIndex = manualIndex ?? ingredients.length
      ingredients[savedIndex] = ingredient
      const position = editorIngredients().findIndex(item => item.manualIndex === savedIndex)
      return closeIngredient(position < 0 ? null : position)
    }
    if (action === 'remove-ingredient') {
      const {line,manualIndex} = state.ingredientEdit
      if (line === undefined) ingredientDraft().splice(manualIndex,1)
      else writeMarkdownIngredient(line,null)
      return closeIngredient(null)
    }
    if (action === 'save-recipe') return saveCurrentRecipe()
    if (action === 'save-settings') state.note = 'Préférences enregistrées.'
    if (action === 'grocery') state.grocery = state.grocery === Number(value) ? null : Number(value)
    if (action === 'accent') state.accent = value
    render()
  })

  listen(root,'input', event => {
    const field = event.target.dataset.field
    const planPart = event.target.dataset.planPart
    if (planPart && state.mealPlan) state.mealPlan[planPart] = planPart === 'day' ? Number(event.target.value) : event.target.value
    if (event.target.dataset.customAccent !== undefined) {
      state.accent = 'Personnalisée'
      state.customAccent = event.target.value
      applyAppearance()
      for (const preset of layout.querySelectorAll('[data-act^="accent:"]')) preset.setAttribute('aria-pressed','false')
    }
    const ingredientPart = event.target.dataset.ingredientPart
    if (ingredientPart && state.ingredientEdit) {
      state.ingredientEdit[ingredientPart] = ingredientPart === 'pantry' ? event.target.checked : event.target.value
      if (ingredientPart === 'name' && state.ingredientEdit.index === null) layout.querySelector('[data-suggestions]').innerHTML = suggestionRows(event.target.value)
    }
    if (!field || field === 'weekStartDay') return
    state[field] = event.target.value
    if (field === 'draftMarkdown') updateMarkdownDraft(event.target.value)
    if (field === 'newItem') layout.querySelector('[data-grocery-suggestions]').innerHTML = grocerySuggestions()
    if (field === 'newSection') event.target.setCustomValidity('')
    if (['query','typeFilter','sort','tagFilter','ingredientFilter','ingredientMode'].includes(field)) {
      const results = layout.querySelector('[data-recipe-results]')
      if (results) results.innerHTML = recipeRows()
    }
  })

  listen(root,'change', event => {
    const target = event.target
    if (target.dataset.offlineGroceryWeek !== undefined) {
      setPlannerWeek(startOfWeek(Number(target.value)))
      render()
      layout.querySelector('[data-offline-grocery-week]')?.focus({preventScroll:true})
      return
    }
    if (target.dataset.archivedRecipes !== undefined) {
      state.showArchivedRecipes = target.checked
      layout.querySelector('[data-recipe-results]').innerHTML = recipeRows()
      return
    }
    if (target.dataset.field === 'theme') {
      state.theme = target.value
      applyAppearance()
      sync?.schedule()
      return
    }
    if (target.dataset.field === 'weekStartDay') {
      const current = state.week === todayWeek()
      const monday = startOfWeek(state.week + 6,1)
      state.weekStartDay = target.value
      setPlannerWeek(current ? todayWeek() : startOfWeek(monday))
      render()
      layout.querySelector('[data-field="weekStartDay"]')?.focus()
      return
    }
    if (target.dataset.stepCheck !== undefined) {
      const steps = state.checkedSteps.get(state.recipe) ?? new Set()
      const step = Number(target.dataset.stepCheck)
      if (target.checked) steps.add(step)
      else steps.delete(step)
      state.checkedSteps.set(state.recipe,steps)
      saveCookingChecklist()
      return
    }
    if (target.dataset.planReplace !== undefined) {
      state.mealPlan.replace = target.checked
      render()
      layout.querySelector('[data-plan-replace]')?.focus()
      return
    }
    if (['day','type'].includes(target.dataset.planPart) && state.mealPlan?.recipe !== undefined) {
      state.mealPlan.replace = false
      render()
      layout.querySelector('[data-plan-part="' + target.dataset.planPart + '"]')?.focus()
      return
    }
    if (target.dataset.ingredientPart === 'unit') {
      render()
      const part = target.value === '__custom__' ? 'customUnit' : 'unit'
      layout.querySelector('[data-ingredient-part="' + part + '"]')?.focus()
      return
    }
    if (target.dataset.grocery !== undefined) {
      const index = Number(target.dataset.grocery)
      groceryItems()[index].done = target.checked
      render()
      return
    }
    if (target.dataset.pickAll !== undefined) {
      state.picked = new Set(target.checked ? currentRecipe().ingredients.keys() : [])
      render()
      layout.querySelector('[data-pick-all]')?.focus({preventScroll:true})
      return
    }
    if (target.dataset.pick !== undefined) {
      const index = Number(target.dataset.pick)
      if (target.checked) state.picked.add(index)
      else state.picked.delete(index)
      render()
      layout.querySelector('[data-pick="' + index + '"]')?.focus({preventScroll:true})
    }
    if (target.dataset.field === 'language') render()
  })

  document.fonts?.load('24px "Material Symbols Rounded"').then(fonts => {
    if (fonts.length) root.classList.add('material-icons-ready')
  }).catch(() => {})
  listen(document,'visibilitychange',() => {
    const date = localDay(new Date())
    if (!sync || document.hidden || date === todayDate) return
    const viewingCurrentWeek = state.week === todayWeek()
    todayDate = date
    if (viewingCurrentWeek) setPlannerWeek(todayWeek())
    render()
  })
  listen(systemDark,'change',applyAppearance)
  listen(window,'online',() => { if (sync) void sync.retry() })
  if (visualViewport) {
    listen(visualViewport,'resize',resizeDialogViewport)
    listen(visualViewport,'scroll',updateDialogViewport)
    updateDialogViewport()
  }
  applyAppearance()
  void boot()
  return () => {
    lifecycle.abort()
    if (held) endHold(held.id)
    layout.replaceChildren()
  }
}
