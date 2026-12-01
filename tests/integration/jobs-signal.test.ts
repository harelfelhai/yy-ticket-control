import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { enqueue } from "@/jobs/queue";
import { onJobEnqueued } from "@/jobs/signal";
import { JOB_TYPES } from "@/jobs/types";
import { db } from "@/lib/db";
import { resetDb } from "../helpers/reset-db";

/**
 * האות "נוצר ג׳וב" יוצא מ-`enqueue` עצמו — הנקודה היחידה שבה ג׳ובים
 * נוצרים — ולכן לולאה שמאטה כשאין עבודה אינה מפספסת ג׳וב חדש.
 */

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("enqueue מעיר את ה-worker", () => {
  it("האות יוצא בכל enqueue — ישיר ובתוך טרנזאקציה", async () => {
    let calls = 0;
    const off = onJobEnqueued(() => {
      calls += 1;
    });

    try {
      await enqueue(db, JOB_TYPES.notify, { event: "ASSIGNED", assignmentId: "a" });
      expect(calls).toBe(1);

      await db.$transaction(async (tx) => {
        await enqueue(tx, JOB_TYPES.notify, { event: "ASSIGNED", assignmentId: "b" });
      });
      expect(calls).toBe(2);
    } finally {
      off();
    }

    expect(await db.job.count()).toBe(2);
  });

  it("מאזין שזורק אינו מכשיל את יצירת הג׳וב", async () => {
    const off = onJobEnqueued(() => {
      throw new Error("מאזין שבור");
    });

    try {
      await expect(
        enqueue(db, JOB_TYPES.notify, { event: "ASSIGNED", assignmentId: "c" }),
      ).resolves.toBeUndefined();
    } finally {
      off();
    }

    expect(await db.job.count()).toBe(1);
  });
});
