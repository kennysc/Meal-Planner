# AGENTS.md

## Shape

- Full-stack meal planner; French-Canadian is primary, English secondary.
- Two independent Node packages, no workspace linking: `frontend/` and `backend/`. Install/run commands from the package directory, not repo root.
- Root `package.json` only has `version:show`.

## Run

- Full stack: `docker compose up --build` from repo root. Frontend `:3000`, API `:4000`, Postgres `:5432`.
- The development backend container generates Prisma, pushes the schema, and starts the dev server. Run `docker compose exec backend npm run seed` explicitly for sample data.
- Production uses the image and separate database in `compose.production.yml`. See `docs/deployment.md`.
- Backend local dev needs DB and env: from `backend/`, `DATABASE_URL=postgresql://mealplanner:mealplanner@localhost:5432/mealplanner?schema=public npm run dev`.
- Frontend local dev: from `frontend/`, `npm run dev`. Vite proxies `/api` to `http://backend:4000`, which only resolves inside Docker; use `VITE_API_URL` or change the proxy target for local backend at `localhost:4000`.

## Commands

- Backend: `npm run dev`, `npm run typecheck`, `npm run build`, `npm run start`, `npm run prisma:generate`, `npm run db:push`, `npm run seed`.
- Frontend: `npm run dev`, `npm run typecheck`, `npm run build` (`tsc -b && vite build`), `npm run lint`, `npm run preview`.
- No test runner is configured in either package. Do not invent test commands.
- Only the frontend has ESLint. Run `npm run lint` from `frontend/` only.
- To typecheck frontend without building assets: `npm run typecheck` from `frontend/`.

## Backend Notes

- Backend is Express 5 + TypeScript ESM + Prisma + PostgreSQL. `backend/src/index.ts` starts the app, `backend/src/app.ts` handles legacy routes and common middleware, and `backend/src/planner.ts` owns the workspace API.
- `backend/tsconfig.json` uses `module`/`moduleResolution: NodeNext`; local TS imports must include `.js` extensions.
- Prisma uses `@prisma/adapter-pg` with a `pg` Pool in `backend/src/prisma.ts`, not Prisma's default connector URL behavior.
- Prisma datasource has no `url` in `schema.prisma`; `DATABASE_URL` is read by `dotenv`/process env and passed through the adapter.
- Schema workflow is `prisma db push`, not migrations. Do not create migration files. After editing `backend/prisma/schema.prisma`, run `npm run prisma:generate` then `npm run db:push` from `backend/`.
- `ensureWeek()` in `backend/src/week.ts` creates/repairs the week, all 14 meal slots, and the shopping list. Week starts Monday in UTC.
- Recipe update intentionally deletes and recreates `recipeTags` and `recipeIngredients` in two Prisma updates. Do not replace with a diff casually.
- `RecipeIngredient.ingredient` has `onDelete: Restrict`; deleting an ingredient used by a recipe will fail unless recipe links are removed first.
- Adding recipe ingredients to a shopping list deduplicates only existing unchecked items with the same ingredient; quantities are concatenated with ` + `.

## Frontend Notes

- Frontend is React 19 + Vite. `frontend/src/App.tsx` mounts the planner, and `frontend/src/planner/` contains its interaction, styling, translations, and workspace API client.
- API base is `import.meta.env.VITE_API_URL ?? ''`; empty base means relative `/api` paths through Vite/Docker routing.
- Keep French-Canadian interface text and the English strings in `frontend/src/planner/i18n.js` in sync. The legacy serializers and their client types live in `backend/src/serializers.ts` and `frontend/src/types.ts`.

## Repo Conventions

- `.env` and `.env.*` are gitignored; do not commit environment files.
- Build artifacts are ignored: `frontend/dist`, `backend/dist`, `backend/generated`.
- `frontend/README.md` contains frontend-specific commands and API URL notes.
- `docs/ui-refresh-plan.md` contains an active phased UI workflow; if working that plan, follow its pause/test/commit gates instead of continuing phases automatically.
