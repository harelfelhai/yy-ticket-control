-- אפיון 1.5: הוואטסאפ עובר דרך שירות הקליטה של העסק (docs/intake-relay.md).
-- המספר והטוקן מוגדרים בסביבה, ולכן יוצא מה ששירת את החיבור ממסך 17 (1.4):
-- הטוקן המוצפן, ה-Coexistence והסנכרון, מי חיבר ומתי, ומצב "מנותק".

-- אין עוד ניתוק במערכת (§7 שורה 103). שורה שנותקה ב-1.4 חוזרת להיות שורה רגילה:
-- המסכים מציגים רק את המספר שמוגדר בסביבה, והבדיקה התקופתית קובעת את המצב שלו.
UPDATE "WaNumber" SET "status" = 'CONNECTED', "lastError" = NULL WHERE "status" = 'DISCONNECTED';

-- AlterEnum
BEGIN;
CREATE TYPE "WaNumberStatus_new" AS ENUM ('CONNECTED', 'ERROR');
ALTER TABLE "public"."WaNumber" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "WaNumber" ALTER COLUMN "status" TYPE "WaNumberStatus_new" USING ("status"::text::"WaNumberStatus_new");
ALTER TYPE "WaNumberStatus" RENAME TO "WaNumberStatus_old";
ALTER TYPE "WaNumberStatus_new" RENAME TO "WaNumberStatus";
DROP TYPE "public"."WaNumberStatus_old";
ALTER TABLE "WaNumber" ALTER COLUMN "status" SET DEFAULT 'CONNECTED';
COMMIT;

-- DropForeignKey
ALTER TABLE "WaNumber" DROP CONSTRAINT "WaNumber_connectedById_fkey";

-- AlterTable
ALTER TABLE "WaNumber" DROP COLUMN "coexistence",
DROP COLUMN "connectedAt",
DROP COLUMN "connectedById",
DROP COLUMN "contactsSyncedAt",
DROP COLUMN "historySyncedAt",
DROP COLUMN "lastWebhookAt",
DROP COLUMN "tokenCipher",
DROP COLUMN "wabaId",
ALTER COLUMN "displayPhone" DROP NOT NULL;
