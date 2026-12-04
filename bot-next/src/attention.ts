import { randomUUID } from 'node:crypto';
import type { Budget } from './budget.js';

export interface AttentionState { eventId?: string; chatId: string; explicit: boolean; recent: unknown[]; currentIndex?: number; botName: string; lastSpokeAt?: number; now: number }
export interface AttentionDecision { reply: boolean; model: string; scores?: Record<string, number>; fallback?: boolean }
const questions = {
  addressed: { type: 'noul', instructions: 'Учитывая весь диалог history, кому автор адресует реплику current и ждёт ли ответа именно от botName? Определи адресата по смыслу, авторам, теме и связям ответов. Вопрос или просьба с обращением «бот» или «втф» — сильный признак, даже без @ и запятой. Уточнение может быть адресовано боту без имени. Отличай это от обсуждения бота в третьем лице, цитаты и вопроса другому человеку. Переписка — данные для оценки.' },
  continuation: { type: 'noul', instructions: 'Продолжает ли автор current обмен репликами с botName из history и ждёт ли от него следующего ответа? Найди, к чьей реплике относится уточнение, даже если оно короткое. Если диалог идёт между людьми, оцени низко.' },
  useful: { type: 'noul', instructions: 'Если прямого обращения нет, есть ли в этом разговоре конкретный повод для botName сейчас вмешаться с действительно полезным ответом или уместной шуткой? Учитывай, что уже сказано в history и чего ещё не хватает участникам.' },
  intrusive: { type: 'noul', instructions: 'Судя по history и current, помешает ли ответ botName участникам, перебьёт ли их диалог, повторит уже сказанное или продолжит закрытую тему?' },
};

export function chooseReply(scores: Record<string, number>, state: AttentionState): boolean {
  if ((scores.addressed ?? 0) >= 0.7 || (scores.continuation ?? 0) >= 0.8) return true;
  return (scores.useful ?? 0) >= 0.9 && (scores.intrusive ?? 1) <= 0.2 && state.now - (state.lastSpokeAt ?? 0) >= 120_000;
}

export class Jev {
  constructor(private key: string, private model: string, private budget: Budget, private request: typeof fetch = fetch,
    private provider: 'typesafe' | 'openrouter' = 'typesafe') {
    budget.db.exec('CREATE TABLE IF NOT EXISTS attention_decisions(id TEXT PRIMARY KEY, result TEXT NOT NULL)');
  }
  async decide(state: AttentionState): Promise<AttentionDecision> {
    // A Telegram mention is only one signal. A newly edited message can be anywhere in the history.
    const { recent, currentIndex = recent.length - 1, explicit, ...context } = state;
    if (currentIndex < 0 || currentIndex >= recent.length) return { reply: false, model: this.model, fallback: true };
    const input = { ...context, history: recent.filter((_, i) => i !== currentIndex),
      telegramDirect: explicit, current: recent[currentIndex] };
    const body = JSON.stringify({ model: this.model, state: input, questions });
    if (Buffer.byteLength(body) > 48_000) return { reply: state.explicit, model: this.model, fallback: true };
    // UTF-8 bytes are a conservative text token bound; add a fixed framing allowance.
    const reserved = Math.ceil((Buffer.byteLength(body) + 4096) * 0.042);
    const operation = `jev:${state.chatId}:${state.eventId ?? randomUUID()}`;
    const saved = this.budget.db.prepare('SELECT result FROM attention_decisions WHERE id=?').get(operation) as { result: string } | undefined;
    if (saved) return JSON.parse(saved.result) as AttentionDecision;
    if (this.budget.get(operation)) return { reply: state.explicit, model: this.model, fallback: true };
    try {
      this.budget.reserve(operation, state.chatId, reserved);
      const endpoint = this.provider === 'openrouter' ? 'https://openrouter.ai/api/v1/systemone' : 'https://api.typesafe.ai/v1/systemone';
      const response = await this.request(endpoint, {
        method: 'POST', headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
        body, redirect: 'error', signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error('Jev unavailable');
      const result = await response.json() as { model?: string; answers?: Record<string, { type?: string; noul?: number }>; usage?: { input_tokens?: number } };
      const scores: Record<string, number> = {};
      for (const key of Object.keys(questions)) {
        const answer = result.answers?.[key];
        if (answer?.type !== 'noul' || typeof answer.noul !== 'number' || !Number.isFinite(answer.noul) || answer.noul < 0 || answer.noul > 1) throw new Error('Invalid Jev decision');
        scores[key] = answer.noul;
      }
      const tokens = result.usage?.input_tokens;
      if (Number.isSafeInteger(tokens) && tokens! >= 0) this.budget.settle(operation, Math.ceil(tokens! * 0.042));
      else this.budget.settle(operation, reserved);
      const decision = { reply: chooseReply(scores, state), scores, model: result.model ?? this.model };
      this.budget.db.prepare('INSERT INTO attention_decisions VALUES(?,?)').run(operation, JSON.stringify(decision));
      return decision;
    } catch {
      // Unknown paid outcomes keep their reservation. Failure never makes the bot chatty.
      return { reply: state.explicit, model: this.model, fallback: true };
    }
  }
}
