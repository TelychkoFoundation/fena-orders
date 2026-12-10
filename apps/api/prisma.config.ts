import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Plain process.env so `prisma generate` (postinstall) works before .env exists.
    url: process.env.DATABASE_URL ?? '',
  },
});
