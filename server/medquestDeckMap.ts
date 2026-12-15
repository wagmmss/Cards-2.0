import type { LearningGap } from '../src/types/deck';
import { sanitizeFsrsDeckKey } from '../src/utils/ankiConnectHelpers';

export interface MedquestDeckRoute {
  deckName: string;
  deckKey: string;
  aulaTag: string;
  tema: string;
  medquestSubtemas: string[];
}

export interface DeckMatchResult {
  matched: boolean;
  deckName?: string;
  deckKey?: string;
  aulaTag?: string;
  tema?: string;
  matchReason: string;
  candidateDecks?: string[];
}

export const MEDQUEST_DECK_ROUTES: MedquestDeckRoute[] = [
  {
    deckName: '5º Ano::Cirurgia Geral::Abdome Agudo Inflamatório',
    deckKey: 'abdome_agudo_inflamatorio',
    aulaTag: 'aula:abdome_agudo_inflamatorio',
    tema: 'Abdome Agudo Inflamatório',
    medquestSubtemas: ['Abdome Agudo Inflamatório (Apendicite e Diverticulite Aguda)'],
  },
  {
    deckName: '5º Ano::Cirurgia Geral::Abdome Agudo Inflamatório',
    deckKey: 'litiase_biliar_vias_biliares',
    aulaTag: 'aula:litiase_biliar_colecistite_coledocolitiase_colangite',
    tema: 'Litíase Biliar, Colecistite, Coledocolitíase e Colangite',
    medquestSubtemas: [
      'Litíase Biliar, Colecistite, Coledocolitíase e Colangite',
      'Doenças do fígado e das vias biliares',
    ],
  },
  {
    deckName: '5º Ano::Cirurgia Geral::Abdome Agudo Inflamatório',
    deckKey: 'pancreatite_aguda_complicacoes',
    aulaTag: 'aula:pancreatite_aguda_complicacoes',
    tema: 'Pancreatite Aguda e Complicações',
    medquestSubtemas: ['Pancreatites Aguda e Crônica e Pseudocistos Pancreáticos'],
  },
  {
    deckName: '5º Ano::Clínica::Cardiologia::Arritmias, Síncope e PCR',
    deckKey: 'arritmias_sincope_pcr',
    aulaTag: 'aula:arritmias_sincope_pcr',
    tema: 'Arritmias, Síncope e PCR',
    medquestSubtemas: ['Taquiarritmias, Bradiarritmias, Síncope e Suporte Avançado (ACLS)'],
  },
  {
    deckName: '5º Ano::Clínica::Cardiologia::Hipertensão Arterial Sistêmica e Crises Hipertensivas',
    deckKey: 'hipertensao_arterial_sistemica',
    aulaTag: 'aula:hipertensao_arterial_sistemica',
    tema: 'Hipertensão Arterial Sistêmica e Crises Hipertensivas',
    medquestSubtemas: ['Hipertensão Arterial Sistêmica e Crises Hipertensivas'],
  },
  {
    deckName: '5º Ano::Clínica::Cardiologia::Síndromes Coronarianas (Agudas e Crônicas)',
    deckKey: 'sindromes_coronarianas',
    aulaTag: 'aula:sindromes_coronarianas',
    tema: 'Síndromes Coronarianas',
    medquestSubtemas: ['Síndromes Coronarianas Agudas (Com e Sem Supra de ST)'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Afecções Benignas da Mama',
    deckKey: 'afeccoes_benignas_mama',
    aulaTag: 'aula:mastologia_benigna_fibroadenomas_mastites',
    tema: 'Afecções Benignas da Mama',
    medquestSubtemas: [
      'Mastologia Benigna: Fibroadenomas, Cistos e Mastites',
      'Mastologia Benignas',
    ],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Climatério, Menopausa e Terapia de Reposição Hormonal (TRH)',
    deckKey: 'climaterio_menopausa_trh',
    aulaTag: 'aula:climaterio_menopausa_trh',
    tema: 'Climatério, Menopausa e TRH',
    medquestSubtemas: ['Climatério, Menopausa e Terapia de Reposição Hormonal (TRH)'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Câncer de Mama',
    deckKey: 'cancer_de_mama',
    aulaTag: 'aula:cancer_de_mama',
    tema: 'Câncer de Mama',
    medquestSubtemas: ['Câncer de Mama: Rastreamento, Diagnóstico e Estadiamento'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Doença Inflamatória Pélvica Aguda e Violência Sexual',
    deckKey: 'dip_violencia_sexual',
    aulaTag: 'aula:dip_violencia_sexual',
    tema: 'DIP e Violência Sexual',
    medquestSubtemas: ['Doença Inflamatória Pélvica (DIP) e Atendimento à Violência Sexual'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Dor Pélvica Crônica',
    deckKey: 'dor_pelvica_cronica',
    aulaTag: 'aula:dor_pelvica_cronica',
    tema: 'Dor Pélvica Crônica e Endometriose',
    medquestSubtemas: ['Endometriose, Adenomiose e Dor Pélvica Crônica'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Métodos Contraceptivos',
    deckKey: 'metodos_contraceptivos',
    aulaTag: 'aula:metodos_contraceptivos',
    tema: 'Métodos Contraceptivos',
    medquestSubtemas: ['Métodos Contraceptivos: Hormonais, DIU e Cirúrgicos'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Rastreamento do Câncer de Colo Uterino',
    deckKey: 'rastreamento_cancer_colo_uterino',
    aulaTag: 'aula:rastreamento_citopatologico_lesoes_cervicais_hpv',
    tema: 'Rastreamento do Câncer de Colo Uterino',
    medquestSubtemas: [
      'Rastreamento Citopatológico e Conduta em Lesões Cervicais (HPV)',
      'Câncer de Colo Uterino e Lesões Precursoras',
    ],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Sangramento Uterino Anormal e Classificação PALM-COEIN',
    deckKey: 'sangramento_uterino_anormal',
    aulaTag: 'aula:sangramento_uterino_anormal',
    tema: 'Sangramento Uterino Anormal e PALM-COEIN',
    medquestSubtemas: [
      'Sangramento Uterino Anormal (SUA) e Classificação PALM-COEIN / Miomatose',
      'Afecções do Corpo Uterino, Endométrio e Sangramento Pós-Menopausa',
    ],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Assistência ao Parto e Partograma',
    deckKey: 'assistencia_parto_partograma',
    aulaTag: 'aula:assistencia_parto_partograma',
    tema: 'Assistência ao Parto e Partograma',
    medquestSubtemas: ['Assistência Clínica ao Trabalho de Parto, Partograma e Distocias'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Assistência Pré-Natal de Baixo e Alto Risco',
    deckKey: 'assistencia_pre_natal',
    aulaTag: 'aula:assistencia_pre_natal',
    tema: 'Assistência Pré-Natal',
    medquestSubtemas: ['Assistência Pré-Natal de Baixo e Alto Risco'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Diabetes Gestacional',
    deckKey: 'diabetes_gestacional',
    aulaTag: 'aula:diabetes_gestacional_diabetes_na_gestacao',
    tema: 'Diabetes Gestacional',
    medquestSubtemas: ['Diabetes Gestacional e Pré-Gestacional'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Infecções na Gestação',
    deckKey: 'infeccoes_na_gestacao',
    aulaTag: 'aula:infeccoes_na_gestacao',
    tema: 'Infecções na Gestação',
    medquestSubtemas: ['Infecções Perinatais e Transmissão Vertical (HIV, Sífilis, Hepatites, EGB)'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Puerpério e Hemorragia Pós-Parto',
    deckKey: 'puerperio_hemorragia_pos_parto',
    aulaTag: 'aula:puerperio_hemorragia_pos_parto',
    tema: 'Puerpério e Hemorragia Pós-Parto',
    medquestSubtemas: ['Puerpério Fisiológico, Patológico e Hemorragia Pós-Parto'],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Sangramentos na Gestação',
    deckKey: 'sangramentos_gestacao',
    aulaTag: 'aula:hemorragias_da_primeira_metade_hemorragias_da_segunda_metade',
    tema: 'Sangramentos na Gestação',
    medquestSubtemas: [
      'Hemorragias da Primeira Metade: Abortamento, Ectópica e Mola',
      'Hemorragias da Segunda Metade: Placenta Prévia e DPP',
    ],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Síndromes Hipertensivas na Gravidez',
    deckKey: 'sindromes_hipertensivas_gravidez',
    aulaTag: 'aula:sindromes_hipertensivas_gravidez',
    tema: 'Síndromes Hipertensivas na Gravidez',
    medquestSubtemas: [
      'Síndromes Hipertensivas na Gravidez (Pré-eclâmpsia e Eclâmpsia)',
      'Síndromes hipertensivas na gestação',
    ],
  },
  {
    deckName: '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Vitalidade Fetal, CTG e Doppler',
    deckKey: 'vitalidade_fetal_ctg',
    aulaTag: 'aula:vitalidade_fetal_ctg',
    tema: 'Vitalidade Fetal, CTG e Doppler',
    medquestSubtemas: ['Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal'],
  },
  {
    deckName: '5º Ano::Medicina Preventiva e Social::Ética Médica, Bioética e Documentação',
    deckKey: 'etica_medica_bioetica_documentacao',
    aulaTag: 'aula:etica_medica_bioetica_documentacao',
    tema: 'Ética Médica, Bioética e Documentação',
    medquestSubtemas: ['Ética Médica, Bioética e Prontuários / Documentos'],
  },
  {
    deckName: '5º Ano::Pediatria::Desordens do Sistema Imune',
    deckKey: 'desordens_sistema_imune',
    aulaTag: 'aula:imunodeficiencias_anafilaxia_alergia_alimentar_urticaria',
    tema: 'Desordens do Sistema Imune',
    medquestSubtemas: ['Imunodeficiências, Alergias e Anafilaxia na Infância'],
  },
];

const STOPWORDS = new Set([
  'a', 'as', 'o', 'os', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'nas', 'nos',
  'com', 'sem', 'para', 'por', 'ao', 'aos', 'ou', 'geral', 'ano', '5o', 'clinica', 'medica',
]);

const GESTATIONAL_IST_SUBTEMAS = new Set([
  'ulceras genitais e infeccoes sexualmente transmissiveis na mulher',
  'vulvovaginites e diagnostico diferencial dos corrimentos vaginais',
  'infeccoes sexualmente transmissiveis ists no adulto',
]);

const GESTATIONAL_TERM_RE = /\b(gestant[ea]s?|gr[aá]vida|gravidez|gesta[cç][aã]o|pr[eé][- ]natal|pu[eé]rper[ao]|parturiente|transmiss[aã]o\s+vertical)\b/gi;
const GESTATIONAL_NEGATION_RE = /\b(?:n[aã]o|sem|nega|negativ[ao]|descarta(?:da)?|exclu[ií](?:da)?|aus[eê]ncia\s+de)\s*$/i;

function hasAffirmativeGestationalContext(stem: string): boolean {
  for (const match of stem.matchAll(GESTATIONAL_TERM_RE)) {
    const start = match.index ?? 0;
    const prefix = stem.slice(Math.max(0, start - 25), start);
    if (!GESTATIONAL_NEGATION_RE.test(prefix)) return true;
  }
  return false;
}

function normalizeText(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/obstreticia/g, 'obstetricia')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function significantTokens(value: string): string[] {
  return [...new Set(normalizeText(value).split(' ').filter((token) => token.length >= 3 && !STOPWORDS.has(token)))];
}

function normalizeDeckFullName(value: string): string {
  return value
    .split('::')
    .map((part) => normalizeText(part))
    .join('::');
}

function resolveActualDeckName(expectedDeckName: string, leafDecks: string[]): string | undefined {
  const exact = leafDecks.find((deck) => deck === expectedDeckName);
  if (exact) return exact;

  const targetFull = normalizeDeckFullName(expectedDeckName);
  const byFull = leafDecks.find((deck) => normalizeDeckFullName(deck) === targetFull);
  if (byFull) return byFull;

  const targetLeaf = normalizeText(expectedDeckName.split('::').at(-1) ?? expectedDeckName);
  const leafMatches = leafDecks.filter((deck) => normalizeText(deck.split('::').at(-1) ?? deck) === targetLeaf);
  return leafMatches.length === 1 ? leafMatches[0] : undefined;
}

function isAreaCompatible(medquestArea: string, ankiDeckName: string): boolean {
  const areaNorm = normalizeText(medquestArea);
  const deckNorm = normalizeText(ankiDeckName);
  if (!areaNorm) return true;
  if (areaNorm.includes('ginecologia') && deckNorm.includes('ginecologia')) return true;
  if (areaNorm.includes('cirurgia') && deckNorm.includes('cirurgia')) return true;
  if (areaNorm.includes('clinica') && deckNorm.includes('clinica')) return true;
  if (areaNorm.includes('pediatria') && deckNorm.includes('pediatria')) return true;
  if (areaNorm.includes('preventiva') && deckNorm.includes('preventiva')) return true;
  return false;
}

function suggestCandidateDecks(medquestArea: string, topic: string, leafDecks: string[]): string[] {
  const topicTokens = new Set(significantTokens(topic));
  return leafDecks
    .map((deck) => {
      const leaf = deck.split('::').at(-1) ?? deck;
      const deckTokens = significantTokens(leaf);
      const overlap = deckTokens.filter((token) => topicTokens.has(token)).length;
      const areaBonus = isAreaCompatible(medquestArea, deck) ? 1 : 0;
      return { deck, score: overlap * 10 + areaBonus };
    })
    .filter((entry) => entry.score >= 10 || (entry.score > 0 && isAreaCompatible(medquestArea, entry.deck)))
    .sort((a, b) => b.score - a.score || a.deck.localeCompare(b.deck, 'pt-BR'))
    .slice(0, 3)
    .map((entry) => entry.deck);
}

/**
 * Mapeia uma questão errada do MedQuest para o deck correspondente no Anki:
 * 1) rota explícita conhecida (tolerando renomeação de pasta pai, ex. Obstretícia -> Obstetrícia);
 * 2) alocação obstétrica óbvia (IST em gestante -> Infecções na Gestação);
 * 3) match dinâmico de alta confiança para novos decks criados no Anki;
 * 4) caso contrário, retorna `matched: false` com sugestões de decks próximos.
 */
export function resolveDeckForGap(
  gap: LearningGap,
  leafDecks: string[],
  existingAulaTagsByDeck: Map<string, string[]> = new Map(),
): DeckMatchResult {
  const topicNorm = normalizeText(gap.topic);
  const area = gap.question?.area ?? '';
  const stem = gap.question?.stem ?? '';

  for (const route of MEDQUEST_DECK_ROUTES) {
    if (!route.medquestSubtemas.some((sub) => normalizeText(sub) === topicNorm)) continue;
    const actualDeck = resolveActualDeckName(route.deckName, leafDecks);
    if (actualDeck) {
      return {
        matched: true,
        deckName: actualDeck,
        deckKey: route.deckKey,
        aulaTag: route.aulaTag,
        tema: route.tema,
        matchReason: 'mapeamento_explicito',
      };
    }
  }

  if (GESTATIONAL_IST_SUBTEMAS.has(topicNorm) && hasAffirmativeGestationalContext(stem)) {
    const infRoute = MEDQUEST_DECK_ROUTES.find((route) => route.deckKey === 'infeccoes_na_gestacao');
    const actualDeck = infRoute ? resolveActualDeckName(infRoute.deckName, leafDecks) : undefined;
    if (infRoute && actualDeck) {
      return {
        matched: true,
        deckName: actualDeck,
        deckKey: infRoute.deckKey,
        aulaTag: infRoute.aulaTag,
        tema: infRoute.tema,
        matchReason: 'alocacao_gestacional',
      };
    }
  }

  const topicTokens = new Set(significantTokens(gap.topic));
  if (topicTokens.size > 0) {
    const scored = leafDecks
      .filter((deck) => isAreaCompatible(area, deck))
      .map((deck) => {
        const leaf = deck.split('::').at(-1) ?? deck;
        const leafTokens = significantTokens(leaf);
        const overlap = leafTokens.filter((token) => topicTokens.has(token)).length;
        const coverage = leafTokens.length > 0 ? overlap / leafTokens.length : 0;
        return { deck, leaf, overlap, coverage };
      })
      .filter((entry) => entry.overlap >= 2 || (entry.overlap === 1 && entry.coverage === 1))
      .sort((a, b) => b.coverage - a.coverage || b.overlap - a.overlap);

    const best = scored[0];
    const second = scored[1];
    if (best && best.coverage >= 0.6 && (!second || best.coverage > second.coverage || best.overlap > second.overlap)) {
      const existingTags = existingAulaTagsByDeck.get(best.deck) ?? [];
      const deckKey = sanitizeFsrsDeckKey(best.leaf);
      return {
        matched: true,
        deckName: best.deck,
        deckKey,
        aulaTag: existingTags.length === 1 ? existingTags[0] : `aula:${deckKey}`,
        tema: best.leaf,
        matchReason: 'match_dinamico_anki',
      };
    }
  }

  return {
    matched: false,
    matchReason: 'sem_deck_correspondente',
    candidateDecks: suggestCandidateDecks(area, gap.topic, leafDecks),
  };
}
