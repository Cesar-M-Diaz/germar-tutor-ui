/** One row of the daily activity log (aggregated per day, local time). */
export interface PracticeLog {
  /** YYYY-MM-DD in the server's local time. */
  day: string;
  /** New words saved that day. */
  words_added: number;
  /** Reviews done that day. */
  reviews: number;
  /** Epoch ms of the day's first event (for sorting). */
  first_at: number;
  /** Epoch ms of the day's last event. */
  last_at: number;
}

export interface DayActivity {
  day: string;
  words_added: number;
  reviews: number;
}

export interface Stats {
  /** Consecutive days with at least 1 event (a word or a review), counting today. */
  streak: number;
  /** Practiced today? (at least 1 event). */
  practicedToday: boolean;
  /** Cumulative totals. */
  totalWords: number;
  totalReviews: number;
  /** Activity over the last 7 days (most recent first). */
  last7Days: DayActivity[];
}
