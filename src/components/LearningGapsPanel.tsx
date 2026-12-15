import React, { useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import type { GenerationMode, LearningGap, LearningGapCause } from '../types/deck';
import { fetchMedquestErrorsApi } from '../utils/apiClient';
import {
  clampNewCardLimit,
  GAP_CAUSE_LABELS,
  getEligibleGaps,
  MAX_GAPS_PER_ROUND,
  MAX_NEW_CARD_LIMIT,
} from '../utils/learningGaps';

const CAUSES = Object.keys(GAP_CAUSE_LABELS) as LearningGapCause[];

const CAUSE_OUTCOME: Record<LearningGapCause, string> = {
  memory: 'Pode virar card.',
  confusion: 'Pode virar card sobre o dado que diferencia as opções.',
  reasoning: 'Não vira card: pratique mais questões e casos.',
  attention: 'Não vira card: ajuste o método de prova.',
};

const MEDQUEST_AREAS = [
  'Clínica Médica',
  'Cirurgia',
  'Ginecologia e Obstetrícia',
  'Pediatria',
  'Medicina Preventiva',
];

const inputClass =
  'px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-700 rounded-md text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none';

interface LearningGapsPanelProps {
  mode: GenerationMode;
  onModeChange: (mode: GenerationMode) => void;
  newCardLimit: number;
  onNewCardLimitChange: (limit: number) => void;
  gaps: LearningGap[];
  onGapsChange: React.Dispatch<React.SetStateAction<LearningGap[]>>;
  /** Questões do MedQuest que já têm card neste deck. */
  usedQuestionIds: Set<number>;
  disabled: boolean;
}

export const LearningGapsPanel: React.FC<LearningGapsPanelProps> = ({
  mode,
  onModeChange,
  newCardLimit,
  onNewCardLimitChange,
  gaps,
  onGapsChange,
  usedQuestionIds,
  disabled,
}) => {
  const [manualTopic, setManualTopic] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [area, setArea] = useState('');
  const [search, setSearch] = useState('');
  const [sinceDate, setSinceDate] = useState('');
  const [includeRecovered, setIncludeRecovered] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<{ text: string; isError: boolean } | null>(
    null
  );

  const eligibleCount = getEligibleGaps(gaps).length;
  const unclassifiedCount = gaps.filter((g) => !g.cause).length;

  const updateGap = (id: string, patch: Partial<LearningGap>) =>
    onGapsChange((prev) => prev.map((g) => (g.id === id ? { ...g, ...patch } : g)));

  const handleAddManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualNote.trim()) return;
    onGapsChange((prev) => [
      {
        id: `manual-${Date.now()}`,
        source: 'manual',
        topic: manualTopic.trim(),
        note: manualNote.trim().slice(0, 600),
      },
      ...prev,
    ]);
    setManualTopic('');
    setManualNote('');
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsImporting(true);
    setImportMessage(null);
    try {
      const listedIds = gaps.flatMap((g) => (g.question ? [g.question.questionId] : []));
      const result = await fetchMedquestErrorsApi({
        area,
        search,
        // Meia-noite no fuso do navegador, não em UTC
        since: sinceDate ? new Date(`${sinceDate}T00:00:00`).toISOString() : undefined,
        includeRecovered,
        excludeIds: [...usedQuestionIds, ...listedIds],
      });
      onGapsChange((prev) => {
        const known = new Set(prev.map((g) => g.id));
        return [...prev, ...result.gaps.filter((g) => !known.has(g.id))];
      });
      const left = result.total - result.gaps.length;
      setImportMessage({
        isError: false,
        text:
          result.gaps.length === 0
            ? 'Nenhum erro novo encontrado com esse filtro.'
            : `${result.gaps.length} erro(s) importado(s).${left > 0 ? ` Ainda há ${left}; importe de novo para ver os próximos.` : ''}`,
      });
    } catch (err) {
      setImportMessage({
        isError: true,
        text: err instanceof Error ? err.message : 'Falha ao importar do MedQuest.',
      });
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="border border-slate-800 rounded-lg bg-[#0F1623] p-4 space-y-4">
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="text-xs font-semibold text-slate-100 mb-2">O que vira card</legend>
        <div className="grid sm:grid-cols-2 gap-2">
          {(
            [
              ['selective', 'Seletivo', 'Núcleo crítico e seus erros. Só acrescenta cards.'],
              ['full', 'Cobertura completa', 'Reconstrói o deck e cobre todo o tema (P1–P4).'],
            ] as const
          ).map(([value, label, description]) => (
            <label
              key={value}
              className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer ${
                mode === value
                  ? 'border-sky-500 bg-sky-950/40'
                  : 'border-slate-700 bg-[#0B0F17] hover:border-slate-600'
              }`}
            >
              <input
                type="radio"
                name="generation-mode"
                value={value}
                checked={mode === value}
                onChange={() => onModeChange(value)}
                className="mt-0.5 accent-sky-400"
              />
              <span>
                <span className="block text-xs font-medium text-slate-100">{label}</span>
                <span className="block text-[11px] text-slate-400">{description}</span>
              </span>
            </label>
          ))}
        </div>

        {mode === 'selective' && (
          <label className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            Máximo de cards novos por rodada
            <select
              value={newCardLimit}
              onChange={(e) => onNewCardLimitChange(clampNewCardLimit(e.target.value))}
              className={`${inputClass} tabular-nums`}
            >
              {Array.from({ length: MAX_NEW_CARD_LIMIT }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
        )}
      </fieldset>

      {mode === 'selective' && (
        <fieldset disabled={disabled} className="space-y-3 pt-4 border-t border-slate-800">
          <legend className="sr-only">Meus erros e dúvidas</legend>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-100">Meus erros e dúvidas</h3>
            <p
              className={`text-[11px] tabular-nums ${
                eligibleCount > MAX_GAPS_PER_ROUND ? 'text-red-300' : 'text-slate-400'
              }`}
            >
              {eligibleCount} de até {MAX_GAPS_PER_ROUND} podem virar card
              {unclassifiedCount > 0 && ` · ${unclassifiedCount} sem causa`}
            </p>
          </div>

          <form onSubmit={handleImport} className="flex flex-wrap gap-2">
            <select
              aria-label="Área no MedQuest"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              className={inputClass}
            >
              <option value="">Todas as áreas</option>
              {MEDQUEST_AREAS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="Tema no MedQuest"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tema (ex.: asma)"
              className={`${inputClass} flex-1 min-w-36`}
            />
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
              Desde
              <input
                type="date"
                value={sinceDate}
                onChange={(e) => setSinceDate(e.target.value)}
                className={`${inputClass} [color-scheme:dark]`}
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeRecovered}
                onChange={(e) => setIncludeRecovered(e.target.checked)}
                className="accent-sky-400"
              />
              Incluir as que acertei depois
            </label>
            <button
              type="submit"
              disabled={isImporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-200 bg-sky-950/70 border border-sky-700/70 rounded-md hover:bg-sky-900/70 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {isImporting ? 'Importando...' : 'Importar erros do MedQuest'}
            </button>
          </form>
          {importMessage && (
            <p
              role="status"
              className={`text-xs ${importMessage.isError ? 'text-red-300' : 'text-emerald-300'}`}
            >
              {importMessage.text}
            </p>
          )}

          <form onSubmit={handleAddManual} className="flex flex-wrap gap-2">
            <input
              type="text"
              aria-label="Tema da dúvida"
              value={manualTopic}
              onChange={(e) => setManualTopic(e.target.value)}
              placeholder="Tema (opcional)"
              className={`${inputClass} w-40`}
            />
            <input
              type="text"
              aria-label="Erro ou dúvida"
              value={manualNote}
              maxLength={600}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="Erro ou dúvida, sem dados de pacientes"
              className={`${inputClass} flex-1 min-w-48`}
            />
            <button
              type="submit"
              disabled={!manualNote.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-800 border border-slate-700 rounded-md hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Adicionar
            </button>
          </form>

          {gaps.length > 0 && (
            <>
              <p className="text-[11px] text-slate-400">
                Escolha a causa de cada erro. Ao gerar o mapa, só os de Memória e Confusão são
                enviados ao Gemini, sem seus dados de usuário e sem os comentários dos professores.
              </p>
              <ul className="max-h-96 overflow-y-auto divide-y divide-slate-800 border border-slate-800 rounded-lg">
                {gaps.map((gap) => (
                  <li key={gap.id} className="p-3 space-y-2 bg-[#0B0F17]">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-100">
                          {gap.topic || 'Sem tema'}
                        </p>
                        {gap.question && (
                          <p className="text-[11px] text-slate-400 tabular-nums">
                            MedQuest {gap.question.questionId}
                            {gap.question.year && ` · ${gap.question.year}`} · errou{' '}
                            {gap.question.wrongCount}x
                            {gap.question.isDiscursive
                              ? ' · discursiva (só o enunciado é enviado)'
                              : ` · marcou ${gap.question.selectedLetter}, gabarito ${gap.question.correctLetter}`}
                            {gap.question.recovered && ' · acertou depois'}
                            {gap.question.hasImage && ' · tem imagem (não enviada)'}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onGapsChange((prev) => prev.filter((g) => g.id !== gap.id))}
                        aria-label={`Remover da lista: ${gap.topic || gap.note}`}
                        className="p-1 text-slate-500 hover:text-red-400 shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {gap.question ? (
                      <details className="text-xs text-slate-300">
                        <summary className="cursor-pointer text-sky-400">Ver questão</summary>
                        <p className="mt-2 whitespace-pre-line leading-relaxed">
                          {gap.question.stem}
                        </p>
                        <ul className="mt-2 space-y-1">
                          {gap.question.alternatives.map((alt) => (
                            <li key={alt.letter}>
                              {alt.letter}) {alt.text}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : (
                      <p className="text-xs text-slate-300">{gap.note}</p>
                    )}

                    <div
                      role="group"
                      aria-label="Causa do erro"
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {CAUSES.map((cause) => (
                        <button
                          key={cause}
                          type="button"
                          aria-pressed={gap.cause === cause}
                          onClick={() =>
                            updateGap(gap.id, { cause: gap.cause === cause ? undefined : cause })
                          }
                          className={`px-2 py-1 text-[11px] rounded border cursor-pointer ${
                            gap.cause === cause
                              ? 'bg-sky-400 border-sky-400 text-slate-950 font-semibold'
                              : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {GAP_CAUSE_LABELS[cause]}
                        </button>
                      ))}
                      {gap.cause && (
                        <span className="text-[11px] text-slate-400">
                          {CAUSE_OUTCOME[gap.cause]}
                        </span>
                      )}
                    </div>

                    {gap.question && (gap.cause === 'memory' || gap.cause === 'confusion') && (
                      <input
                        type="text"
                        aria-label="O que faltou lembrar"
                        value={gap.note}
                        maxLength={600}
                        onChange={(e) => updateGap(gap.id, { note: e.target.value })}
                        placeholder="O que faltou lembrar ou o que você confundiu? (opcional)"
                        className={`${inputClass} w-full`}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </fieldset>
      )}
    </div>
  );
};
