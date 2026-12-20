import { createStructuredModelClient } from '../web/server/planningAiGateway.mjs';

const apiKey = process.env.MOIMIN_AI_MODEL_KEY || process.env.GEMINI_API_KEY;
const model = process.env.MOIMIN_AI_MODEL;
if (!apiKey || !model) {
  console.error('Set MOIMIN_AI_MODEL and MOIMIN_AI_MODEL_KEY (or GEMINI_API_KEY).');
  process.exitCode = 1;
} else {
  // This one-shot compatibility check deliberately uses synthetic content only.
  const generate = createStructuredModelClient({
    provider: 'gemini',
    allowGeminiDevelopment: true,
    modelUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model,
    apiKey,
  });
  try {
    const result = await generate({
      name: 'synthetic_connection_check',
      instruction: 'Return the item identifier supported by the synthetic record. Do not invent items.',
      schema: { type: 'object', additionalProperties: false, required: ['itemId'], properties: { itemId: { type: 'string', enum: ['water'] } } },
      data: { question: 'What should the example walker bring?', records: [{ itemId: 'water', text: 'The example walker brings water.' }] },
      outputTokens: 256,
      signal: AbortSignal.timeout(25_000),
    });
    if (result?.itemId !== 'water') throw new Error('INVALID_MODEL_RESULT');
    console.log('PASS: Gemini returned schema-valid output grounded in the synthetic record.');
  } catch (error) {
    console.error('Gemini synthetic connection check failed:', error.code || 'MODEL_UNAVAILABLE');
    process.exitCode = 1;
  }
}