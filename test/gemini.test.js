const test = require('node:test');
const assert = require('node:assert/strict');

const { _test } = require('../express-backend/routes/loginModes/gemini');
const { toGeminiPayload, extractText, textParts } = _test;

test('translates OpenAI messages to Gemini contents and systemInstruction', () => {
  const payload = toGeminiPayload({
    model: 'gemini-2.5-flash',
    messages: [
      { role: 'system', content: 'Answer briefly.' },
      { role: 'user', content: 'Explain REST APIs' },
      { role: 'assistant', content: 'A REST API uses HTTP...' }
    ],
    temperature: 0.5,
    top_p: 0.7,
    max_tokens: 100,
    stop: ['END']
  });

  assert.deepEqual(payload.systemInstruction, { parts: [{ text: 'Answer briefly.' }] });
  assert.deepEqual(payload.contents, [
    { role: 'user', parts: [{ text: 'Explain REST APIs' }] },
    { role: 'model', parts: [{ text: 'A REST API uses HTTP...' }] }
  ]);
  assert.deepEqual(payload.generationConfig, { temperature: 0.5, topP: 0.7, maxOutputTokens: 100, stopSequences: ['END'] });
});

test('supports text array content and image data URLs', () => {
  assert.deepEqual(textParts([
    { type: 'text', text: 'Describe this' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }
  ]), [
    { text: 'Describe this' },
    { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }
  ]);
});

test('extractText joins Gemini response parts', () => {
  const body = { candidates: [{ content: { parts: [{ text: 'Hello ' }, { text: 'world' }] } }] };
  assert.equal(extractText(body), 'Hello world');
  assert.equal(extractText({}), '');
});
