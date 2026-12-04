import type { Api, Context, Model } from '@earendil-works/pi-ai';

export const FREE_MODEL = 'google/gemma-4-31b-it:free';
const visionModels = [FREE_MODEL, 'google/gemma-4-26b-a4b-it:free'];
const textModels = [...visionModels, 'recursive/flint-v1.1:free'];

export function freeRoute(vision: boolean) {
  return {
    models: vision ? visionModels : textModels,
    provider: { max_price: { prompt: 0, completion: 0 } },
  };
}

export function isFreeModel(model: Model<Api>) {
  return model.provider === 'openrouter' && model.id === FREE_MODEL;
}

/** Each Telegram input already carries a fresh conversation window. Pi stores
 * overlapping windows, old photos and tool outputs in its durable transcript.
 * Keep system patches (including tool declarations) and this entire turn only. */
export function replyWindow(context: Context): Context {
  const start = context.messages.findLastIndex(message => message.role === 'user');
  if (start <= 0) return context;
  return { ...context, messages: context.messages.filter((message, i) => i >= start || message.role === 'system') };
}

export function freeOptions(model: Model<Api>, context: Context) {
  if (!isFreeModel(model)) return {};
  const vision = context.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image'));
  return {
    onPayload(payload: unknown) {
      // Some free providers reject an explicit reasoning effort, including "none".
      const { reasoning, ...body } = payload as Record<string, unknown>;
      return { ...body, model: FREE_MODEL, ...freeRoute(vision) };
    },
  };
}
