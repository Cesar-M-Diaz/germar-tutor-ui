/** Una fila del log de actividad diaria (agregado por día, hora local). */
export interface PracticeLog {
  /** YYYY-MM-DD en hora local del servidor. */
  day: string;
  /** Palabras nuevas guardadas ese día. */
  words_added: number;
  /** Repasos realizados ese día. */
  reviews: number;
  /** Epoch ms del primer evento del día (para ordenar). */
  first_at: number;
  /** Epoch ms del último evento del día. */
  last_at: number;
}

export interface DayActivity {
  day: string;
  words_added: number;
  reviews: number;
}

export interface Stats {
  /** Días consecutivos con al menos 1 evento (palabra o repaso), contando hoy. */
  streak: number;
  /** ¿Practicó hoy? (al menos 1 evento). */
  practicedToday: boolean;
  /** Totales acumulados. */
  totalWords: number;
  totalReviews: number;
  /** Actividad de los últimos 7 días (la más reciente primero). */
  last7Days: DayActivity[];
}
