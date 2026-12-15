# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The imported `AGENTS.md` above is the source of truth for commands, run setup, and backend/frontend gotchas. Update it there, not here. This file only adds context that `AGENTS.md` doesn't cover.

## Validation (mirrors CI)

There are no tests. CI (`.github/workflows/ci.yml`, Node 22) runs these checks. Run the same ones before calling work done:

- `backend/`: `npm ci && npm run prisma:generate && npm run typecheck && npm run build`
- `frontend/`: `npm ci && npm run lint && npm run build`

Backend `typecheck` also checks `prisma/seed.ts` through `tsconfig.scripts.json`. The Prisma client must be generated before backend typecheck can pass.

## Architecture

- **Data model** (`backend/prisma/schema.prisma`): a `Week` (Monday start, UTC) has 14 `MealEntry` rows (7 days × `DINNER`/`SUPPER`; in French, "Diner" means lunch and "Souper" means dinner) and a single `ShoppingList` with `ShoppingListItem`s. A `Recipe` connects to `Tag` and `Ingredient` through the `RecipeTag`/`RecipeIngredient` join tables. A meal entry can point to a recipe. Recipes are archived (`isArchived`), not deleted.
- **Request flow**: each route in `backend/src/app.ts` validates its body inline with zod, queries Prisma, and returns results through `backend/src/serializers.ts` (plus the local `serializeWeek`). Week endpoints call `ensureWeek()` so missing slots and lists get repaired lazily. Day and meal order come from `backend/src/constants.ts`.
- **Meal suggestions** (`/api/search/meal-suggestions`): merges non-archived recipe names with past `MealEntry` titles for planner autocomplete.
- **Frontend**: a single-page app with no router. `App.tsx` holds the planner, recipes, and history views plus the shopping panel as component state, and calls the typed fetch wrappers in `api.ts`. Responsive tiers are phone `0-639px`, tablet `640-1023px`, and desktop `1024px+` (media queries in `App.css`).
- **Seed** (`backend/prisma/seed.ts`): idempotent, upserts sample recipes by name and uses `ensureWeek()`. It runs on every Docker backend start.

## Versioning

- The version (currently `0.2.0`) appears in the root, `backend/`, and `frontend/` `package.json` files. Keep all three in sync when bumping it.
- Release notes go in `CHANGELOG.md`, written in French (semver: MAJOR/MINOR/PATCH). The product spec is `README.md`, also in French.
