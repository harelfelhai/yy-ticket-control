import "dotenv/config";
import { db } from "../src/lib/db";
import { seedInitialData } from "../src/lib/seed";

/**
 * נקודת הכניסה של `npm run db:seed`. הלוגיקה עצמה ב-`src/lib/seed.ts`, כדי
 * שאותו seed ירוץ גם בעליית השרת (`SEED_ON_BOOT=1`) באירוח שאין בו shell.
 *
 * הרצה: npx tsx prisma/seed.ts
 */
seedInitialData()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
