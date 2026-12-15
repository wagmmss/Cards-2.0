import { useEffect, useState } from 'react';
import type { GenerationMode, LearningGap } from '../types/deck';
import { clampNewCardLimit, DEFAULT_NEW_CARD_LIMIT } from '../utils/learningGaps';

const STORAGE_KEY = 'cards2_selective_v1';

function loadSaved(): { mode: GenerationMode; limit: number; gaps: LearningGap[] } {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      mode: parsed?.mode === 'full' ? 'full' : 'selective',
      limit: clampNewCardLimit(parsed?.limit),
      gaps: Array.isArray(parsed?.gaps)
        ? parsed.gaps.filter((g: LearningGap | null) => typeof g?.id === 'string')
        : [],
    };
  } catch {
    return { mode: 'selective', limit: DEFAULT_NEW_CARD_LIMIT, gaps: [] };
  }
}

/** Preferências do modo seletivo e fila de erros, salvas só neste navegador. */
export function useSelectiveSettings() {
  const [saved] = useState(loadSaved);
  const [generationMode, setGenerationMode] = useState<GenerationMode>(saved.mode);
  const [newCardLimit, setNewCardLimit] = useState<number>(saved.limit);
  const [learningGaps, setLearningGaps] = useState<LearningGap[]>(saved.gaps);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mode: generationMode, limit: newCardLimit, gaps: learningGaps })
      );
    } catch {
      // Ignore quota exceeded
    }
  }, [generationMode, newCardLimit, learningGaps]);

  return {
    generationMode,
    setGenerationMode,
    newCardLimit,
    setNewCardLimit,
    learningGaps,
    setLearningGaps,
  };
}
