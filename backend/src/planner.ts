import { MealKind, MealStatus, MealType, Prisma, ShoppingSection } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { orderedDays } from './constants.js'
import { prisma } from './prisma.js'
import { getWeekStart } from './week.js'

const dayMs = 86_400_000
const isoDay = (date: Date) => date.toISOString().slice(0, 10)
const dateFrom = (value: string) => new Date(value + 'T00:00:00Z')
const weekday = (date: Date) => orderedDays[(date.getUTCDay() + 6) % 7]
const sectionNames: Record<ShoppingSection, string> = {
  PRODUCE: 'Fruits et légumes',
  MEAT: 'Viandes',
  DAIRY: 'Produits laitiers',
  PANTRY: 'Garde-manger',
  OTHER: 'Autres',
}

const id = z.string().regex(/^[a-z0-9-]{8,80}$/i)
const label = z.string().trim().min(1).max(250)
const dateKey = z.iso.date()
const recipeInput = z.object({
  id,
  create: z.boolean().optional(),
  name: label,
  url: z.string().max(2048),
  notes: z.string().max(20_000),
  markdown: z.string().max(160_000),
  yield: z.string().max(250),
  favorite: z.boolean(),
  archived: z.boolean(),
  types: z.array(label).max(100),
  tags: z.array(label).max(100),
  ingredients: z.array(z.tuple([
    label, z.string().max(250), z.boolean(), z.boolean(), z.string().max(250).nullable(),
    z.string().trim().max(1000).nullish(),
  ])).max(500),
})
const mealDetails = z.object({
  note: z.string().max(20_000).optional(),
  status: z.enum(MealStatus).optional(),
})
const mealInput = z.object({
  date: dateKey,
  type: z.enum(MealType),
  meal: z.union([mealDetails.extend({
    kind: z.literal(MealKind.RECIPE).optional(),
    recipeId: id,
    name: z.string().max(250).optional(),
    leftover: z.boolean().optional(),
    url: z.string().max(2048).optional(),
  }), mealDetails.extend({
    kind: z.enum([MealKind.RESTAURANT, MealKind.CUSTOM]),
    name: z.string().trim().max(250),
  }).refine(meal => meal.kind !== MealKind.CUSTOM || meal.name.length > 0, { path: ['name'] })]).nullable(),
})
const groceryDetails = z.object({
  name: label,
  quantity: z.string().max(250),
  aisle: label,
  done: z.boolean(),
  ingredientId: id.optional(),
  recipeId: id.optional(),
})
const groceryInput = z.union([
  z.object({id,week:dateKey,create:z.literal(false),item:groceryDetails.partial()}),
  z.object({id,week:dateKey,create:z.literal(true).optional(),item:groceryDetails.nullable()}),
])
const preference = z.union([
  z.object({key:z.literal('settings'),value:z.object({
    weekStartDay:z.enum(['Samedi','Dimanche','Lundi']).optional(),
    language:z.enum(['Français (Canada)','English (Canada)']).optional(),
    theme:z.enum(['Système','Clair','Foncé']).optional(),
    accent:z.enum(['Vert forêt','Bleu','Terracotta','Personnalisée']).optional(),
    customAccent:z.string().regex(/^#[a-f\d]{6}$/i).optional(),
  })}),
  z.object({key:z.enum(['sections','types','units']),value:z.array(z.string().max(250)).max(1500)}),
  z.object({key:z.string().regex(/^aisle:.+$/u).max(300),value:label}),
  z.object({key:z.string().regex(/^order:.+$/u).max(300),value:z.array(z.string().min(1).max(250)).max(5000)}),
  z.object({key:z.string().regex(/^catalog:.+$/u).max(300),value:z.object({name:label,weeks:z.array(dateKey).max(5000)})}),
])
const mutation = z.object({
  revision: z.string().optional(),
  recipes: z.array(recipeInput).max(100),
  deletedRecipes: z.array(id).max(100).default([]),
  meals: z.array(mealInput).max(100),
  groceries: z.array(groceryInput).max(500),
  groceryChecks: z.array(z.object({id, done: z.boolean()})).max(500).default([]),
  preferences: z.array(preference).max(1000),
})
const revisionKey = 'workspace-revision'

const recipeRelations = {
  recipeTags: { include: { tag: true } },
  recipeIngredients: { include: { ingredient: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.RecipeInclude

// A legacy meal could be saved with just a title. Give it a recipe without changing the
// meal's title, note, saved link, status or calendar slot.
async function linkLegacyMeals() {
  const meals = await prisma.mealEntry.findMany({
    where: { kind: MealKind.RECIPE, recipeId: null, NOT: { title: '' } },
    select: { id: true, title: true, recipeUrl: true },
  })
  for (const meal of meals) {
    const name = meal.title.trim().slice(0, 250)
    if (!name) continue
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.mealEntry.updateMany({
        where: { id: meal.id, kind: MealKind.RECIPE, recipeId: null, title: meal.title, recipeUrl: meal.recipeUrl },
        data: { kind: MealKind.RECIPE },
      })
      if (!claimed.count) return
      const recipe = await tx.recipe.upsert({
        where: { name },
        create: { name, url: meal.recipeUrl },
        update: {},
      })
      await tx.mealEntry.update({ where: { id: meal.id }, data: { recipeId: recipe.id } })
    })
  }
}

type Tx = Prisma.TransactionClient
type RecipeInput = z.infer<typeof recipeInput>

async function saveRecipe(tx: Tx, input: RecipeInput) {
  const data = {
    name: input.name,
    url: input.url || null,
    notes: input.notes,
    markdown: input.markdown,
    yieldText: input.yield,
    isFavorite: input.favorite,
    isArchived: input.archived,
    types: [...new Set(input.types)],
  }
  if (input.create === false) await tx.recipe.update({ where: { id: input.id }, data })
  else await tx.recipe.upsert({ where: { id: input.id }, create: { id: input.id, ...data }, update: data })

  // Keep the legacy replacement semantics and commit both sets of links with the recipe.
  await tx.recipeTag.deleteMany({ where: { recipeId: input.id } })
  await tx.recipeIngredient.deleteMany({ where: { recipeId: input.id } })
  for (const name of [...new Set(input.tags)]) {
    const tag = await tx.tag.upsert({ where: { name }, create: { name }, update: {} })
    await tx.recipeTag.create({ data: { recipeId: input.id, tagId: tag.id } })
  }
  const ingredients = []
  for (const [sortOrder, [name, quantityText, isPantryStaple, fromMarkdown, group, preparation]] of input.ingredients.entries()) {
    const ingredient = await tx.ingredient.upsert({ where: { name }, create: { name }, update: {} })
    ingredients.push({ recipeId: input.id, ingredientId: ingredient.id, quantityText, isPantryStaple, fromMarkdown, sortOrder, group, preparation: preparation || null })
  }
  if (ingredients.length) await tx.recipeIngredient.createMany({ data: ingredients })
}

async function canonicalWeek(tx: Tx, date: Date) {
  const startDate = getWeekStart(date)
  return tx.week.upsert({ where: { startDate }, create: { startDate }, update: {} })
}

const emptyMeal = { kind: MealKind.RECIPE, title: '', notes: '', recipeId: null, recipeUrl: null, isLeftover: false, status: MealStatus.PLANNED }

async function deleteRecipes(tx: Tx, ids: string[]) {
  // Prevent a new meal from linking to a recipe in between clearing its slots and deleting it.
  await tx.$queryRaw`SELECT "id" FROM "Recipe" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`
  await tx.mealEntry.updateMany({ where: { recipeId: { in: ids } }, data: emptyMeal })
  await tx.recipe.deleteMany({ where: { id: { in: ids } } })
}

export const plannerRouter = Router()

plannerRouter.get('/workspace', async (_request, response) => {
  await linkLegacyMeals()
  const [recipes, weeks, preferences] = await prisma.$transaction([
    prisma.recipe.findMany({ include: recipeRelations, orderBy: { name: 'asc' } }),
    prisma.week.findMany({
      include: {
        mealEntries: { where: { OR: [{ recipeId: { not: null } }, { kind: { not: MealKind.RECIPE } }] } },
        shoppingList: { include: { items: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } } },
      },
      orderBy: { startDate: 'asc' },
    }),
    prisma.plannerPreference.findMany(),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })

  response.json({
    recipes: recipes.map(recipe => ({
      id: recipe.id,
      name: recipe.name,
      url: recipe.url ?? '',
      notes: recipe.notes,
      markdown: recipe.markdown,
      yield: recipe.yieldText,
      favorite: recipe.isFavorite,
      archived: recipe.isArchived,
      types: recipe.types,
      tags: recipe.recipeTags.map(({ tag }) => tag.name),
      ingredients: recipe.recipeIngredients.map(line => [
        line.ingredient.name, line.quantityText, line.isPantryStaple, line.fromMarkdown, line.group, line.preparation,
      ]),
    })),
    meals: weeks.flatMap(week => week.mealEntries.map(meal => ({
      date: isoDay(new Date(week.startDate.getTime() + orderedDays.indexOf(meal.dayOfWeek) * dayMs)),
      type: meal.mealType,
      meal: {
        kind: meal.kind,
        recipeId: meal.recipeId,
        name: meal.title,
        note: meal.notes,
        leftover: meal.isLeftover,
        url: meal.recipeUrl || undefined,
        status: meal.status,
      },
    }))),
    groceries: weeks.flatMap(week => week.shoppingList?.items.map(item => ({
      id: item.id,
      week: isoDay(week.startDate),
      item: {
        name: item.label,
        quantity: item.quantityText ?? '',
        aisle: item.sectionName ?? (item.section ? sectionNames[item.section] : 'Autres'),
        done: item.checked,
        ingredientId: item.ingredientId || undefined,
        recipeId: item.sourceRecipeId || undefined,
      },
    })) ?? []),
    revision: preferences.find(({ key }) => key === revisionKey)?.value ?? 'initial',
    preferences: Object.fromEntries(preferences.filter(({ key }) => key !== revisionKey).map(({ key, value }) => [key, value])),
  })
})

plannerRouter.patch('/workspace', async (request, response) => {
  const changes = mutation.parse(request.body)
  const revision = randomUUID()
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(724061)`
    const current = await tx.plannerPreference.findUnique({where:{key:revisionKey}})
    if (changes.revision !== undefined && changes.revision !== (current?.value ?? 'initial')) {
      throw Object.assign(new Error('Le planificateur a changé sur le serveur.'), {status:409, code:'workspace-changed'})
    }
    for (const recipe of changes.recipes) await saveRecipe(tx, recipe)
    for (const { date, type, meal } of changes.meals) {
      const day = dateFrom(date)
      const week = await canonicalWeek(tx, day)
      const where = { weekId: week.id, dayOfWeek: weekday(day), mealType: type }
      if (!meal) {
        await tx.mealEntry.updateMany({ where, data: emptyMeal })
        continue
      }
      const details = {
        notes: meal.note ?? '',
        status: meal.status ?? MealStatus.PLANNED,
      }
      let data
      if ('recipeId' in meal) {
        const recipe = await tx.recipe.findUniqueOrThrow({ where: { id: meal.recipeId }, select: { name: true, url: true } })
        data = {
          ...details,
          kind: MealKind.RECIPE,
          title: meal.name?.trim() || recipe.name,
          recipeId: meal.recipeId,
          recipeUrl: meal.url || recipe.url,
          isLeftover: meal.leftover ?? false,
        }
      } else {
        data = { ...details, kind: meal.kind, title: meal.name, recipeId: null, recipeUrl: null, isLeftover: false }
      }
      await tx.mealEntry.upsert({ where: { weekId_dayOfWeek_mealType: where }, create: { ...where, ...data }, update: data })
    }
    for (const { id, week, item, create } of changes.groceries) {
      if (!item) {
        await tx.shoppingListItem.deleteMany({ where: { id, shoppingList: { week: { startDate: getWeekStart(dateFrom(week)) } } } })
        continue
      }
      if (create === false) {
        await tx.shoppingListItem.updateMany({
          where: { id, shoppingList: { week: { startDate: getWeekStart(dateFrom(week)) } } },
          data: { label:item.name, quantityText:item.quantity === undefined ? undefined : item.quantity || null,
            sectionName:item.aisle, checked:item.done },
        })
        continue
      }
      const storedWeek = await canonicalWeek(tx, dateFrom(week))
      const list = await tx.shoppingList.upsert({ where: { weekId: storedWeek.id }, create: { weekId: storedWeek.id }, update: {} })
      const data = {
        label: item.name,
        quantityText: item.quantity || null,
        sectionName: item.aisle,
        checked: item.done,
      }
      const existing = await tx.shoppingListItem.findUnique({ where: { id }, select: { shoppingListId: true } })
      if (existing && existing.shoppingListId !== list.id) throw Object.assign(new Error('Article hors de cette liste.'), { status: 409 })
      const ingredientId = item.ingredientId ?? (item.recipeId ? (await tx.ingredient.findUnique({ where: { name: item.name }, select: { id: true } }))?.id : undefined)
      await tx.shoppingListItem.upsert({
        where: { id },
        create: { id, shoppingListId: list.id, ingredientId, sourceRecipeId: item.recipeId, ...data },
        update: data,
      })
    }
    for (const { id, done } of changes.groceryChecks) {
      await tx.shoppingListItem.updateMany({ where: { id }, data: { checked: done } })
    }
    for (const { key, value } of changes.preferences) {
      let next = value
      if (key === 'settings' && typeof value === 'object' && !Array.isArray(value)) {
        const previous = (await tx.plannerPreference.findUnique({ where: { key } }))?.value
        if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
          next = { ...previous, ...value }
        }
      }
      await tx.plannerPreference.upsert({ where: { key }, create: { key, value: next }, update: { value: next } })
    }
    if (changes.deletedRecipes.length) await deleteRecipes(tx, changes.deletedRecipes)
    await tx.plannerPreference.upsert({where:{key:revisionKey},create:{key:revisionKey,value:revision},update:{value:revision}})
  }, { timeout: 30_000 })
  response.set('X-Workspace-Revision',revision).sendStatus(204)
})
