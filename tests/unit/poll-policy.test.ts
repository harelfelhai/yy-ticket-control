import { describe, expect, it } from "vitest";
import {
  ACTIVE_POLL_INTERVAL_MS,
  IDLE_AFTER_MS,
  IDLE_POLL_INTERVAL_MS,
  nextPollDelayMs,
} from "@/jobs/poll-policy";
import { onJobEnqueued, signalJobEnqueued } from "@/jobs/signal";

/**
 * קצב הסריקה של ה-worker — מה שמאפשר לשירות להירדם בתוכנית ה-Free.
 *
 * הלולאה עצמה תלויה בטיימרים ולכן אינה נבדקת כאן; נבדקות שתי החלטות
 * הטהורות שהיא מורכבת מהן: כמה להמתין, ומי מתעורר כשנוצר ג׳וב.
 */

describe("nextPollDelayMs — הקצב לפי העבודה האחרונה", () => {
  const now = 1_700_000_000_000;

  it("מיד אחרי עבודה — הקצב המהיר", () => {
    expect(nextPollDelayMs(now, now)).toBe(ACTIVE_POLL_INTERVAL_MS);
  });

  it("רגע לפני תום הדקה — עדיין מהיר", () => {
    expect(nextPollDelayMs(now - IDLE_AFTER_MS + 1, now)).toBe(ACTIVE_POLL_INTERVAL_MS);
  });

  it("בתום הדקה — יורד לקצב הפנוי", () => {
    expect(nextPollDelayMs(now - IDLE_AFTER_MS, now)).toBe(IDLE_POLL_INTERVAL_MS);
  });

  it("אחרי שעה בלי עבודה — עדיין הקצב הפנוי, לא גדל עוד", () => {
    expect(nextPollDelayMs(now - 60 * 60_000, now)).toBe(IDLE_POLL_INTERVAL_MS);
  });

  it("שעון שזז אחורה נחשב כעבודה טרייה — סריקה מיותרת עדיפה על שינה בטעות", () => {
    expect(nextPollDelayMs(now + 5_000, now)).toBe(ACTIVE_POLL_INTERVAL_MS);
  });

  it("הקצב הפנוי ארוך מחלון השינה של Railway (5–10 דקות)", () => {
    expect(IDLE_POLL_INTERVAL_MS).toBeGreaterThan(10 * 60_000);
    expect(IDLE_POLL_INTERVAL_MS).toBeGreaterThan(ACTIVE_POLL_INTERVAL_MS);
  });
});

describe("signal — האות שמעיר את הלולאות", () => {
  it("מאזין רשום נקרא בכל אות, ומפסיק אחרי הסרה", () => {
    let calls = 0;
    const off = onJobEnqueued(() => {
      calls += 1;
    });

    signalJobEnqueued();
    signalJobEnqueued();
    expect(calls).toBe(2);

    off();
    signalJobEnqueued();
    expect(calls).toBe(2);
  });

  it("מאזין שזורק אינו עוצר את האות ואינו זורק החוצה", () => {
    let reached = false;
    const offBroken = onJobEnqueued(() => {
      throw new Error("מאזין שבור");
    });
    const offGood = onJobEnqueued(() => {
      reached = true;
    });

    try {
      expect(() => signalJobEnqueued()).not.toThrow();
      expect(reached).toBe(true);
    } finally {
      offBroken();
      offGood();
    }
  });
});
