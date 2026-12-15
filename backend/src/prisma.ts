import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'
import { Pool } from 'pg'
import { config } from './config.js'

const pool = new Pool({ connectionString: config.databaseUrl })
const schema = new URL(config.databaseUrl).searchParams.get('schema') ?? 'public'
const adapter = new PrismaPg(pool, { schema })

export const prisma = new PrismaClient({ adapter })
