import cors from 'cors'
import express from 'express'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MealKind, MealStatus, Prisma, ShoppingSection } from '@prisma/client'
import { z } from 'zod'
import { prisma } from './prisma.js'
import { ensureWeek, weekInclude, weekLabel } from './week.js'
import { serializeMealEntry, serializeRecipe, serializeShoppingItem } from './serializers.js'
import { plannerRouter } from './planner.js'

const app = express()

if (process.env.NODE_ENV !== 'production') app.use(cors({exposedHeaders:['X-Workspace-Revision']}))
app.use(express.json({ limit: '512kb' }))
app.use('/api/planner', plannerRouter)

function normalizeUniqueList(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
}

const weekWithEntries = { include: weekInclude } satisfies Prisma.WeekDefaultArgs

function serializeWeek(week: Prisma.WeekGetPayload<typeof weekWithEntries>, locale: string) {
  return {
    id: week.id,
    startDate: week.startDate,
    label: weekLabel(week.startDate, locale),
    meals: week.mealEntries.map(serializeMealEntry),
    shoppingList: {
      id: week.shoppingList?.id,
      items: week.shoppingList?.items.map(serializeShoppingItem) ?? [],
    },
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

app.get('/api/weeks/current', async (req, res, next) => {
  try {
    const locale = String(req.query.locale ?? 'fr-CA')
    const week = await ensureWeek()
    res.json({ week: serializeWeek(week, locale) })
  } catch (error) {
    next(error)
  }
})

app.get('/api/weeks', async (req, res, next) => {
  try {
    const locale = String(req.query.locale ?? 'fr-CA')
    await ensureWeek()
    const weeks = await prisma.week.findMany({
      include: {
        mealEntries: true,
      },
      orderBy: { startDate: 'desc' },
      take: 12,
    })

    res.json({
      weeks: weeks.map((week) => ({
        id: week.id,
        startDate: week.startDate,
        label: weekLabel(week.startDate, locale),
        highlights: week.mealEntries.filter((entry) => entry.title.trim()).slice(0, 4).map((entry) => entry.title),
      })),
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/weeks/:weekId', async (req, res, next) => {
  try {
    const locale = String(req.query.locale ?? 'fr-CA')
    const week = await prisma.week.findUniqueOrThrow({
      where: { id: req.params.weekId },
      include: weekInclude,
    })

    res.json({ week: serializeWeek(week, locale) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/weeks', async (req, res, next) => {
  try {
    const locale = String(req.query.locale ?? 'fr-CA')
    const bodySchema = z.object({
      date: z.string().datetime({ offset: true }).or(z.string().date()),
    })
    const body = bodySchema.parse(req.body)
    const week = await ensureWeek(new Date(body.date))

    res.status(201).json({ week: serializeWeek(week, locale) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/weeks/:weekId/copy-previous', async (req, res, next) => {
  try {
    const currentWeek = await prisma.week.findUniqueOrThrow({ where: { id: req.params.weekId } })
    const previousWeek = await prisma.week.findFirst({
      where: { startDate: { lt: currentWeek.startDate } },
      include: { mealEntries: true },
      orderBy: { startDate: 'desc' },
    })

    if (!previousWeek) {
      res.status(404).json({ message: 'Aucune semaine précédente disponible.' })
      return
    }

    await prisma.$transaction(
      previousWeek.mealEntries.map((entry) =>
        prisma.mealEntry.updateMany({
          where: {
            weekId: currentWeek.id,
            dayOfWeek: entry.dayOfWeek,
            mealType: entry.mealType,
          },
          data: {
            title: entry.title,
            notes: entry.notes,
            status: entry.status,
            kind: entry.kind,
            recipeId: entry.recipeId,
            recipeUrl: entry.recipeUrl,
          },
        }),
      ),
    )

    const week = await prisma.week.findUniqueOrThrow({ where: { id: currentWeek.id }, include: weekInclude })
    res.json({ week: { id: week.id, startDate: week.startDate, meals: week.mealEntries.map(serializeMealEntry) } })
  } catch (error) {
    next(error)
  }
})

app.put('/api/weeks/:weekId/meals/:mealId', async (req, res, next) => {
  try {
    const bodySchema = z.object({
      title: z.string().default(''),
      notes: z.string().default(''),
      status: z.nativeEnum(MealStatus).default(MealStatus.PLANNED),
      recipeId: z.string().cuid().nullable().optional(),
      recipeUrl: z.string().url().nullable().optional().or(z.literal('')),
    })

    const body = bodySchema.parse(req.body)
    const existingMeal = await prisma.mealEntry.findFirstOrThrow({ where: { id: req.params.mealId, weekId: req.params.weekId } })
    const meal = await prisma.mealEntry.update({
      where: { id: existingMeal.id },
      data: {
        title: body.title,
        notes: body.notes,
        status: body.status,
        kind: body.recipeId ? MealKind.RECIPE : existingMeal.kind,
        recipeId: body.recipeId ?? null,
        recipeUrl: body.recipeUrl || null,
      },
      include: {
        recipe: {
          include: {
            recipeTags: { include: { tag: true } },
            recipeIngredients: { include: { ingredient: true }, orderBy: { sortOrder: 'asc' } },
          },
        },
      },
    })

    res.json({ meal: serializeMealEntry(meal) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/weeks/:weekId/meals/:mealId/add-recipe-ingredients', async (req, res, next) => {
  try {
    const bodySchema = z.object({ ingredientIds: z.array(z.string().cuid()).default([]) })
    const body = bodySchema.parse(req.body)

    const meal = await prisma.mealEntry.findFirstOrThrow({
      where: { id: req.params.mealId, weekId: req.params.weekId },
      include: {
        recipe: {
          include: {
            recipeIngredients: { include: { ingredient: true } },
          },
        },
        week: { include: { shoppingList: true } },
      },
    })

    if (!meal.recipe || !meal.week.shoppingList) {
      res.status(400).json({ message: 'Aucune recette associée à ce repas.' })
      return
    }

    const ingredientsToAdd = meal.recipe.recipeIngredients.filter((ingredient) => body.ingredientIds.includes(ingredient.ingredientId))

    const existingItems = await prisma.shoppingListItem.findMany({
      where: {
        shoppingListId: meal.week.shoppingList.id,
        ingredientId: { in: ingredientsToAdd.map((ingredient) => ingredient.ingredientId) },
        checked: false,
      },
    })
    const existingByIngredientId = new Map(existingItems.map((item) => [item.ingredientId, item]))
    const writes: Prisma.PrismaPromise<unknown>[] = []

    for (const ingredient of ingredientsToAdd) {
      const existing = existingByIngredientId.get(ingredient.ingredientId)
      if (existing) {
        const quantityText = [existing.quantityText, ingredient.quantityText].filter(Boolean).join(' + ')
        writes.push(prisma.shoppingListItem.update({
          where: { id: existing.id },
          data: {
            quantityText: quantityText || null,
            sourceRecipeId: meal.recipe.id,
            sourceMealEntryId: meal.id,
          },
        }))
        existingByIngredientId.set(ingredient.ingredientId, { ...existing, quantityText: quantityText || null })
        continue
      }

      writes.push(prisma.shoppingListItem.create({
        data: {
          shoppingListId: meal.week.shoppingList.id,
          ingredientId: ingredient.ingredientId,
          label: ingredient.ingredient.name,
          quantityText: ingredient.quantityText || null,
          sourceRecipeId: meal.recipe.id,
          sourceMealEntryId: meal.id,
        },
      }))
    }

    if (writes.length > 0) await prisma.$transaction(writes)

    const shoppingList = await prisma.shoppingList.findUniqueOrThrow({
      where: { id: meal.week.shoppingList.id },
      include: { items: { include: { ingredient: true }, orderBy: [{ checked: 'asc' }, { createdAt: 'asc' }] } },
    })

    res.json({ items: shoppingList.items.map(serializeShoppingItem) })
  } catch (error) {
    next(error)
  }
})

app.get('/api/weeks/:weekId/shopping-list', async (req, res, next) => {
  try {
    const shoppingList = await prisma.shoppingList.findFirstOrThrow({
      where: { weekId: req.params.weekId },
      include: { items: { include: { ingredient: true }, orderBy: [{ checked: 'asc' }, { createdAt: 'asc' }] } },
    })
    res.json({ items: shoppingList.items.map(serializeShoppingItem) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/weeks/:weekId/shopping-list/items', async (req, res, next) => {
  try {
    const bodySchema = z.object({
      label: z.string().min(1),
      quantityText: z.string().optional(),
      section: z.nativeEnum(ShoppingSection).nullable().optional(),
    })
    const body = bodySchema.parse(req.body)
    const shoppingList = await prisma.shoppingList.findFirstOrThrow({ where: { weekId: req.params.weekId } })
    const item = await prisma.shoppingListItem.create({
      data: {
        shoppingListId: shoppingList.id,
        label: body.label,
        quantityText: body.quantityText || null,
        section: body.section ?? null,
      },
    })

    res.status(201).json({ item: serializeShoppingItem(item) })
  } catch (error) {
    next(error)
  }
})

app.patch('/api/shopping-list/items/:itemId', async (req, res, next) => {
  try {
    const bodySchema = z.object({
      checked: z.boolean().optional(),
      label: z.string().min(1).optional(),
      quantityText: z.string().nullable().optional(),
    })

    const body = bodySchema.parse(req.body)
    const item = await prisma.shoppingListItem.update({
      where: { id: req.params.itemId },
      data: {
        checked: body.checked,
        label: body.label,
        quantityText: body.quantityText,
      },
    })

    res.json({ item: serializeShoppingItem(item) })
  } catch (error) {
    next(error)
  }
})

app.delete('/api/shopping-list/items/:itemId', async (req, res, next) => {
  try {
    await prisma.shoppingListItem.delete({ where: { id: req.params.itemId } })
    res.status(204).send()
  } catch (error) {
    next(error)
  }
})

app.get('/api/tags', async (_req, res, next) => {
  try {
    const tags = await prisma.tag.findMany({ orderBy: { name: 'asc' } })
    res.json({ tags })
  } catch (error) {
    next(error)
  }
})

app.get('/api/search/meal-suggestions', async (req, res, next) => {
  try {
    const q = String(req.query.q ?? '').trim()
    if (!q) {
      res.json({ suggestions: [] })
      return
    }

    const recipes = await prisma.recipe.findMany({
      where: { isArchived: false, name: { contains: q, mode: Prisma.QueryMode.insensitive } },
      include: { recipeTags: { include: { tag: true } } },
      orderBy: [{ isFavorite: 'desc' }, { updatedAt: 'desc' }],
      take: 6,
    })

    const mealHistory = await prisma.mealEntry.findMany({
      where: { title: { contains: q, mode: Prisma.QueryMode.insensitive }, NOT: { title: '' } },
      distinct: ['title'],
      orderBy: { updatedAt: 'desc' },
      take: 6,
    })

    res.json({
      suggestions: [
        ...recipes.map((recipe) => ({
          id: recipe.id,
          label: recipe.name,
          type: 'recipe',
          recipeId: recipe.id,
          recipeUrl: recipe.url,
          tags: recipe.recipeTags.map((recipeTag) => recipeTag.tag.name),
        })),
        ...mealHistory
          .filter((meal) => !recipes.some((recipe) => recipe.name.toLowerCase() === meal.title.toLowerCase()))
          .map((meal) => ({
            id: meal.id,
            label: meal.title,
            type: 'history',
            recipeId: meal.recipeId,
            recipeUrl: meal.recipeUrl,
            tags: [],
          })),
      ],
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/recipes', async (req, res, next) => {
  try {
    const search = String(req.query.search ?? '').trim()
    const tags = String(req.query.tags ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const ingredients = String(req.query.ingredients ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    const ingredientMode = String(req.query.ingredientMode ?? 'any') === 'all' ? 'all' : 'any'

    const andFilters: Prisma.RecipeWhereInput[] = []

    if (search) {
      andFilters.push({ name: { contains: search, mode: Prisma.QueryMode.insensitive } })
    }

    if (tags.length > 0) {
      andFilters.push(
        ...tags.map((tagName) => ({
          recipeTags: {
            some: {
              tag: { name: { contains: tagName, mode: Prisma.QueryMode.insensitive } },
            },
          },
        })),
      )
    }

    if (ingredients.length > 0) {
      if (ingredientMode === 'all') {
        andFilters.push(
          ...ingredients.map((ingredient) => ({
            recipeIngredients: {
              some: { ingredient: { name: { contains: ingredient, mode: Prisma.QueryMode.insensitive } } },
            },
          })),
        )
      } else {
        andFilters.push({
          OR: ingredients.map((ingredient) => ({
            recipeIngredients: {
              some: { ingredient: { name: { contains: ingredient, mode: Prisma.QueryMode.insensitive } } },
            },
          })),
        })
      }
    }

    const where: Prisma.RecipeWhereInput = {
      isArchived: false,
      ...(andFilters.length > 0 ? { AND: andFilters } : {}),
    }

    const recipes = await prisma.recipe.findMany({
      where,
      include: {
        recipeTags: { include: { tag: true } },
        recipeIngredients: { include: { ingredient: true }, orderBy: { sortOrder: 'asc' } },
        mealEntries: { select: { updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 1 },
        _count: { select: { mealEntries: true } },
      },
      orderBy: [{ isFavorite: 'desc' }, { sortOrder: 'asc' }, { updatedAt: 'desc' }],
    })

    res.json({
      recipes: recipes.map((recipe) => ({
        ...serializeRecipe(recipe),
        lastMadeAt: recipe.mealEntries[0]?.updatedAt ?? null,
        usageCount: recipe._count.mealEntries,
      })),
    })
  } catch (error) {
    next(error)
  }
})

app.post('/api/recipes', async (req, res, next) => {
  try {
    const bodySchema = z.object({
      name: z.string().min(1),
      url: z.union([z.string().url(), z.literal('')]).optional(),
      notes: z.string().optional(),
      isFavorite: z.boolean().optional(),
      tags: z.array(z.string().min(1)).default([]),
      ingredients: z
        .array(
          z.object({
            name: z.string().min(1),
            quantityText: z.string().optional(),
            preparation: z.string().trim().max(1000).nullish(),
            group: z.string().optional(),
            isPantryStaple: z.boolean().optional(),
          }),
        )
        .default([]),
    })

    const body = bodySchema.parse(req.body)
    const tagNames = normalizeUniqueList(body.tags)
    const recipe = await prisma.recipe.create({
      data: {
        name: body.name.trim(),
        url: body.url || null,
        notes: body.notes ?? '',
        isFavorite: body.isFavorite ?? false,
        recipeTags: {
          create: await Promise.all(
            tagNames.map(async (tagName) => {
              const tag = await prisma.tag.upsert({ where: { name: tagName }, update: {}, create: { name: tagName } })
              return { tagId: tag.id }
            }),
          ),
        },
        recipeIngredients: {
          create: await Promise.all(
            body.ingredients.map(async (ingredient, index) => {
              const ingredientRecord = await prisma.ingredient.upsert({
                where: { name: ingredient.name.trim() },
                update: {},
                create: { name: ingredient.name.trim() },
              })
              return {
                ingredientId: ingredientRecord.id,
                quantityText: ingredient.quantityText ?? '',
                preparation: ingredient.preparation || null,
                group: ingredient.group?.trim() || null,
                sortOrder: index,
                isPantryStaple: ingredient.isPantryStaple ?? false,
              }
            }),
          ),
        },
      },
      include: {
        recipeTags: { include: { tag: true } },
        recipeIngredients: { include: { ingredient: true }, orderBy: { sortOrder: 'asc' } },
      },
    })

    res.status(201).json({ recipe: serializeRecipe(recipe) })
  } catch (error) {
    next(error)
  }
})

app.put('/api/recipes/:recipeId', async (req, res, next) => {
  try {
    const bodySchema = z.object({
      name: z.string().min(1),
      url: z.union([z.string().url(), z.literal('')]).optional(),
      notes: z.string().optional(),
      isFavorite: z.boolean().optional(),
      isArchived: z.boolean().optional(),
      tags: z.array(z.string().min(1)).default([]),
      ingredients: z
        .array(
          z.object({
            name: z.string().min(1),
            quantityText: z.string().optional(),
            preparation: z.string().trim().max(1000).nullish(),
            group: z.string().optional(),
            isPantryStaple: z.boolean().optional(),
          }),
        )
        .default([]),
    })

    const body = bodySchema.parse(req.body)

    const tagNames = normalizeUniqueList(body.tags)
    const recipe = await prisma.$transaction(async (tx) => {
      await tx.recipe.update({
        where: { id: req.params.recipeId },
        data: {
          name: body.name.trim(),
          url: body.url || null,
          notes: body.notes ?? '',
          isFavorite: body.isFavorite ?? false,
          isArchived: body.isArchived ?? false,
          recipeTags: { deleteMany: {} },
          recipeIngredients: { deleteMany: {} },
        },
      })

      return tx.recipe.update({
        where: { id: req.params.recipeId },
        data: {
          recipeTags: {
            create: await Promise.all(
              tagNames.map(async (tagName) => {
                const tag = await tx.tag.upsert({ where: { name: tagName }, update: {}, create: { name: tagName } })
                return { tagId: tag.id }
              }),
            ),
          },
          recipeIngredients: {
            create: await Promise.all(
              body.ingredients.map(async (ingredient, index) => {
                const name = ingredient.name.trim()
                const ingredientRecord = await tx.ingredient.upsert({
                  where: { name },
                  update: {},
                  create: { name },
                })
                return {
                  ingredientId: ingredientRecord.id,
                  quantityText: ingredient.quantityText ?? '',
                  preparation: ingredient.preparation || null,
                  group: ingredient.group?.trim() || null,
                  sortOrder: index,
                  isPantryStaple: ingredient.isPantryStaple ?? false,
                }
              }),
            ),
          },
        },
        include: {
          recipeTags: { include: { tag: true } },
          recipeIngredients: { include: { ingredient: true }, orderBy: { sortOrder: 'asc' } },
        },
      })
    })

    res.json({ recipe: serializeRecipe(recipe) })
  } catch (error) {
    next(error)
  }
})

app.post('/api/recipes/:recipeId/archive', async (req, res, next) => {
  try {
    const recipe = await prisma.recipe.update({
      where: { id: req.params.recipeId },
      data: { isArchived: true },
      include: { recipeTags: { include: { tag: true } }, recipeIngredients: { include: { ingredient: true } } },
    })
    res.json({ recipe: serializeRecipe(recipe) })
  } catch (error) {
    next(error)
  }
})

app.use('/api', (_req, res) => { res.status(404).json({ message: 'Ressource introuvable.' }) })
const publicDirectory = resolve(process.env.PUBLIC_DIRECTORY || 'public')
if (existsSync(resolve(publicDirectory, 'index.html'))) {
  const manifestPath = resolve(publicDirectory, 'manifest.webmanifest')
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    app.get('/manifest.webmanifest', (request, response, next) => {
      const queryColor = request.query.color
      const hasColor = typeof queryColor === 'string' && /^[a-f0-9]{6}$/i.test(queryColor)
      if (!hasColor) response.vary('Cookie')
      const hex = hasColor ? queryColor : request.headers.cookie?.match(/(?:^|;\s*)mealplanner_theme=([0-9a-f]{6})(?:;|$)/)?.[1]
      if (!hex) return next()

      const color = '#' + hex
      response.set('Cache-Control', 'no-cache').type('application/manifest+json')
        .json({ ...manifest, theme_color: color, background_color: color })
    })
  }
  app.use(express.static(publicDirectory, { maxAge: '1h', setHeaders(res, path) {
    if (path.endsWith('/index.html') || path.endsWith('/sw.js') || path.endsWith('/manifest.webmanifest')) {
      res.setHeader('Cache-Control', 'no-cache')
    }
  } }))
}

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof z.ZodError) {
    res.status(400).json({ message: 'Donnees invalides.', issues: error.issues })
    return
  }

  if (error instanceof SyntaxError || (typeof error === 'object' && error && 'status' in error && error.status === 413)) {
    res.status(error instanceof SyntaxError ? 400 : 413).json({ message: 'Requête invalide ou trop volumineuse.' })
    return
  }
  if (error instanceof Error && 'status' in error && error.status === 409) {
    res.status(409).json({ message: error.message, code: 'code' in error ? error.code : undefined })
    return
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2025') {
      res.status(404).json({ message: 'Ressource introuvable.' })
      return
    }

    if (error.code === 'P2002') {
      res.status(409).json({ message: 'Cette valeur existe deja.' })
      return
    }

    if (error.code === 'P2003') {
      res.status(409).json({ message: 'Cette ressource est encore utilisee.' })
      return
    }
  }

  console.error(error)
  res.status(500).json({ message: 'Erreur interne du serveur.' })
})

export { app }
