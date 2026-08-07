import { drizzle } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import * as schema from "@/db/schema";

const databaseUrl = process.env.DATABASE_URL;

export const db = databaseUrl 
  ? drizzle(neon(databaseUrl), { schema }) 
  : ({} as ReturnType<typeof drizzle<typeof schema>>);

export * from "@/db/schema";
