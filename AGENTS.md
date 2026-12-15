# Cards-2.0 — Instruções para Google AI Studio e Agentes

Este repositório implementa o **Internato-First Card Architect** (validador, curador, buscador de mídias médicas e exportador/sincronizador Anki FSRS).

## Modo Cérebro Externo (Google AI Studio / Antigravity)
Quando você (ou qualquer conta do Google AI Studio conectada a este repositório) atuar como o cérebro clínico para criar ou refatorar decks JSON:

1. **Doutrina Internato-First (Poda Estrita):**
   - Foco em raciocínio clínico prático à beira do leito: condutas imediatas, diagnósticos diferenciais, prescrições/doses, classificação de gravidade e semiologia. Residência (R1) é estritamente secundária.
   - **Podar sem dó:** duplicatas conceituais, séries fragmentadas (`1/3`, `2/3`), decoreba histopatológica/bioquímica sem decisão clínica, medidas anatômicas estáticas sem conduta e escores/epônimos obsoletos.
2. **Regras Estritas do Linter (`src/utils/wozniakLinter.ts`):**
   - **`basic` (ativo):** pergunta atômica (1 única decisão/alavanca, sem `COMPOUND_QUESTION`, sem resposta Sim/Não passiva), resposta curta (`<= 15` palavras e `<= 110` caracteres, **sem `;`**).
   - **`cloze`:** **apenas 1 lacuna `{{c1::...}}`** (ou múltiplas ocorrências de `c1` se necessário, nunca `c2+`), **proibido usar `::dica`** (`CLOZE_HAS_HINT`), `answer` deve ser `""`.
   - **`topic`:** proibido conter palavras-chave ou radicais da resposta/lacuna (`TOPIC_SPOILER`).
   - **Verso (`hint`):** `<b>Comentário:</b>` conciso (1–2 frases com contraste diferencial quando houver diagnóstico/conduta confundível).
3. **Mídias e Reconhecimento Visual:**
   - Zero imagens duplicadas no mesmo deck (`DUPLICATE_IMAGE_IN_DECK`).
   - Toda `<img>` exige legenda `<i>...</i>` com `>= 6` palavras descritivas.
   - Cards de reconhecimento de imagem na frente devem usar `image_mode: "recognition"` (sem dar spoiler textual na pergunta).
   - Preservar áudios locais (`[sound:...]`), respeitando o limite máximo de **1 áudio por card**.
4. **Validação Obrigatória:**
   - Todo deck refatorado deve passar por `reconcileDeckIdsAndMedia`, `curateAndRebalanceDeck` e `lintDeck` atingindo **`0` erros, `0` avisos e `canExport: true`**.
   - Preservar os `id` numéricos originais para manter o histórico FSRS no Anki; ao desmembrar um card, manter o `id` original no primeiro polo e gerar novos IDs únicos para os demais.

## Fluxo Enxuto por Aula — Chat + Cards 2.0 CLI

1. **Coletar contexto.** Ao receber “Terminei a aula de [tema]”, rode `npm run aula:contexto -- --tema "[tema]" --deck "[deck]" --out contexto.json`. Use `--subtemas`, `--area` ou `--desde` quando o recorte exigir. Trabalhe a partir das fichas-resumo, do snapshot do Anki e do recorte do MedQuest. Faça o raciocínio clínico no chat, com zero chamadas à API do Gemini no fluxo diário.
2. **Selecionar o núcleo.** Inclua decisões frequentes no internato ou cujo esquecimento atrase uma conduta. Justifique com “Lembrar disso muda minha decisão de X para Y”. Inclua conteúdo introdutório quando cair em provas. Detalhe exclusivo de prova, sem utilidade clínica, só entra se recorrer em outra questão ou o usuário disser “quero memorizar”.
3. **Triar os erros.** Use a bateria atual e o histórico para localizar recorrências e erros em aberto. Entre os erros recuperados, `recoveredSameSession` diferencia o acerto na mesma sessão do acerto posterior. Pergunte a causa apenas quando a resposta mudar o destino entre memorizar, praticar ou consultar. Quando uma imagem do enunciado puder mudar a interpretação ou o tipo de card, use `--baixar-imagens` e examine a imagem antes de decidir. Se o MedQuest estiver indisponível, prepare o núcleo com os materiais e o Anki e sinalize a pendência do MedQuest na prévia.
4. **Resolver divergências.** Coloque a conduta clínica na frente. Registre a convenção da prova no verso em uma frase com fonte e ano. Preserve o `question_id` em `exam_refs`, inclusive quando a questão tem ano nulo.
5. **Apresentar uma prévia.** Ordene por consequência clínica e use os erros para desempatar. Mostre o saldo de ativos da aula (volume orgânico e focado na densidade clínica, sem limite fixo arbitrário de cards). Exiba o alerta simples de atraso do Anki distinguindo vencidos antes de hoje e previstos para hoje. Preserve mídia e histórico FSRS. Use a tag `aula:<slug>` na árvore existente, conte uma vez cada ID que aparece em mais de um recorte e preserve as demais tags de aula de um card compartilhado ao retirar o vínculo atual.
6. **Aprovar em duas etapas.** Com “Aprove”, rode `npm run aula:validar -- --lote lote.json --contexto contexto.json` e apresente o resultado. Para simular, use `npm run aula:aplicar -- --lote lote.json --contexto contexto.json --dry-run`. Só com o comando explícito “Aplique no Anki”, rode `npm run aula:aplicar -- --lote lote.json --contexto contexto.json --confirmar-anki`. Se o snapshot divergir, gere nova prévia para aprovação.

## Modo Global — “Atualizar erros” (Multi-Deck MedQuest → Anki)

Quando o usuário disser **“Atualizar erros”**, execute o fluxo completo de ponta a ponta no chat (zero chamadas à API externa do Gemini) para **todos** os erros ainda não catalogados em `data/triagem_state.json` **e** eventuais **reincidências** (`lastWrongAt` posterior ao `updatedAt` da triagem anterior), cobrindo todos os decks do Anki de uma vez:

1. **Coletar contexto global.** Rode `npm run erros:contexto -- --baixar-imagens --out /tmp/erros_contexto.json`. Se `resumo.totalPendentes === 0`, informe que não há erros pendentes, mostre `cargaGlobalAnki` (`vencidosAntesDeHoje` e `previstosParaHoje`) e encerre.
2. **Triar todos os erros com deck.** Inspecione imagens em `data/cache_imagens/` via `read_file` quando `hasImage` for verdadeiro, e consulte fichas-resumo listadas em `materiais` quando necessário. Para cada erro mapeado em `decks`:
   - Se já houver card ativo claro cobrindo exatamente o erro: registre `linked_card` em `triagemUpdates` (ou `operations.update` + `updated_card` se precisar aprimorar contraste/conduta, obrigatório nas reincidências com card fraco).
   - Se houver card suspenso relevante para erro aberto/reincidente: use `operations.unsuspend` (+ `update` se necessário) com `updated_card`/`linked_card`.
   - Se for lacuna clínica nova: crie card atômico em `operations.add` + `created_card` seguindo a Doutrina Internato-First, o `wozniakLinter.ts` (0 erros, 0 avisos) e `exam_refs` (preservando `question_id` e `year` mesmo quando `null`).
   - Se for detalhe exclusivo de prova sem utilidade clínica e não recorrente: registre `consult` ou `practice` em `triagemUpdates`.
3. **Tratar erros sem deck correspondente.** Não crie decks novos automaticamente. Se o caso pertencer claramente a um deck afim existente (ex.: IST na gestante → `Infecções na Gestação`), aloque-o nesse plano; caso contrário, liste em `semDeckReportados` do lote (ficando fora do `triagem_state.json` até haver deck ou decisão do usuário).
4. **Validar e aplicar direto no Anki.** Monte `/tmp/erros_lote.json` (formato `{ version: 1, createdAt, mode: "erros", decks: [...], semDeckReportados: [...] }`), salve cópia datada em `revisoes/erros_YYYY-MM-DD_HHMM.json`, valide com `npm run erros:validar -- --lote /tmp/erros_lote.json --contexto /tmp/erros_contexto.json` (exige `valid: true`, `0` erros e `0` avisos), simule `--dry-run` e aplique diretamente com `npm run erros:aplicar -- --lote /tmp/erros_lote.json --contexto /tmp/erros_contexto.json --confirmar-anki`. Só pare antes de aplicar se houver erro técnico/conflito ou questão discursiva sem gabarito cuja conduta seja incerta nos materiais.
5. **Entregar resumo final.** Liste por deck os cards criados/atualizados/reativados/triados (com `question_id`), os erros em `semDeckReportados`, e a carga atual do Anki.
