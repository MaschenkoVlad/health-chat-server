import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Generation needs no database. Commands that connect require DATABASE_URL.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
});
