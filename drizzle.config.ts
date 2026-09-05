import { defineConfig } from "drizzle-kit";

function sanitizeUrl(raw: string | undefined): string {
  if (!raw) return raw as unknown as string;
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith("`") && s.endsWith("`"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/&amp;/g, "&").replace(/\s+/g, "");
}

export default defineConfig({
  schema: "./db/schema.ts",
  out: "./db/migrations",
  dialect: "postgresql",
  dbCredentials: { url: sanitizeUrl(process.env.DATABASE_URL) ?? process.env.DATABASE_URL! },
  verbose: true,
  strict: true,
});
