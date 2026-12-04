import type { Api, Context, Model } from '@earendil-works/pi-ai';

export const FREE_MODEL = 'nvidia/nemotron-3.5-super-vl:free';
const gemma = 'google/gemma-4-31b-it:free';
const visionModels = [FREE_MODEL, gemma, 'google/gemma-4-26b-a4b-it:free'];
const textModels = [FREE_MODEL, gemma, 'recursive/flint-v1.1:free'];

export function freeRoute(vision: boolean) {
  return {
    models: vision ? visionModels : textModels,
    provider: { max_price: { prompt: 0, completion: 0 } },
  };
}

export function isFreeModel(model: Model<Api>) {
  return model.provider === 'openrouter' && model.id === FREE_MODEL;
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
