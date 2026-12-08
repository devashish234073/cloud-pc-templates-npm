const express = require('express');
const https = require('https');
const { routes, requireEnabled } = require('../routeState');

const router = express.Router();
router.use(requireEnabled('gemini'));

const GEMINI_HOST = 'generativelanguage.googleapis.com';

function upstream(method, upstreamPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: GEMINI_HOST,
      path: upstreamPath,
      method,
      headers: {
        'x-goog-api-key': routes.gemini.apiKey,
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function textParts(content) {
  if (typeof content === 'string') return [{ text: content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap(part => {
    if (typeof part === 'string') return [{ text: part }];
    if (part?.type === 'text') return [{ text: part.text || '' }];
    if (part?.type === 'image_url' && part.image_url?.url) {
      const match = /^data:([^;]+);base64,(.+)$/.exec(part.image_url.url);
      if (match) return [{ inlineData: { mimeType: match[1], data: match[2] } }];
    }
    return [];
  });
}

function toGeminiPayload(body) {
  const contents = [];
  const systemParts = [];

  for (const message of body.messages || []) {
    const parts = textParts(message.content);
    if (!parts.length) continue;
    if (message.role === 'system') {
      systemParts.push(...parts);
      continue;
    }
    contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts });
  }

  const generationConfig = {};
  if (body.temperature !== undefined) generationConfig.temperature = body.temperature;
  if (body.top_p !== undefined) generationConfig.topP = body.top_p;
  if (body.max_tokens !== undefined) generationConfig.maxOutputTokens = body.max_tokens;
  if (Array.isArray(body.stop)) generationConfig.stopSequences = body.stop;
  else if (typeof body.stop === 'string') generationConfig.stopSequences = [body.stop];

  const payload = { contents };
  if (systemParts.length) payload.systemInstruction = { parts: systemParts };
  if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;
  return payload;
}

function extractText(body) {
  const parts = body?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map(part => part.text || '').join('');
}

router.get('/v1/models', async (req, res, next) => {
  try {
    const result = await upstream('GET', '/v1beta/models');
    const source = result.body?.models || [];
    const data = source
      .filter(model => !model.supportedGenerationMethods || model.supportedGenerationMethods.includes('generateContent'))
      .map(model => ({
        id: String(model.name || '').replace(/^models\//, ''),
        object: 'model',
        created: 0,
        owned_by: 'google'
      }))
      .filter(model => model.id);
    res.status(result.status).json({ object: 'list', data });
  } catch (error) { next(error); }
});

router.post('/v1/chat/completions', async (req, res, next) => {
  try {
    const model = encodeURIComponent(req.body.model || 'gemini-2.5-flash');
    const geminiBody = toGeminiPayload(req.body);
    const streaming = req.body.stream === true;
    const action = streaming ? 'streamGenerateContent' : 'generateContent';
    const upstreamPath = `/v1beta/models/${model}:${action}${streaming ? '?alt=sse' : ''}`;

    if (streaming) {
      const payload = JSON.stringify(geminiBody);
      const upstreamReq = https.request({
        hostname: GEMINI_HOST,
        path: upstreamPath,
        method: 'POST',
        headers: {
          'x-goog-api-key': routes.gemini.apiKey,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      }, upstreamRes => {
        res.status(upstreamRes.statusCode || 200).set({
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive'
        });
        let buffer = '';
        upstreamRes.on('data', chunk => {
          buffer += chunk.toString();
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() || '';
          for (const event of events) {
            const dataLines = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
            if (!dataLines) continue;
            try {
              const geminiChunk = JSON.parse(dataLines);
              if (geminiChunk.error) {
                res.write(`data: ${JSON.stringify({ error: geminiChunk.error })}\n\n`);
                continue;
              }
              const content = extractText(geminiChunk);
              if (content) {
                res.write(`data: ${JSON.stringify({ id: String(Date.now()), object: 'chat.completion.chunk', model: req.body.model, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] })}\n\n`);
              }
              const reason = geminiChunk?.candidates?.[0]?.finishReason;
              if (reason) {
                res.write(`data: ${JSON.stringify({ id: String(Date.now()), object: 'chat.completion.chunk', model: req.body.model, choices: [{ index: 0, delta: {}, finish_reason: reason === 'STOP' ? 'stop' : 'length' }] })}\n\n`);
              }
            } catch {}
          }
        });
        upstreamRes.on('end', () => { res.write('data: [DONE]\n\n'); res.end(); });
      });
      upstreamReq.on('error', error => {
        res.write(`data: ${JSON.stringify({ error: error.message })}\n\ndata: [DONE]\n\n`);
        res.end();
      });
      upstreamReq.write(payload);
      upstreamReq.end();
      return;
    }

    const result = await upstream('POST', upstreamPath, geminiBody);
    if (result.status >= 400) {
      const message = result.body?.error?.message || `Gemini error (HTTP ${result.status})`;
      res.set('X-Ollama-Error', message);
      return res.status(result.status).json({ error: { message, type: 'gemini_error', code: result.status } });
    }

    const usage = result.body?.usageMetadata || {};
    res.status(result.status).json({
      id: String(Date.now()),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: req.body.model,
      choices: [{
        index: 0,
        finish_reason: result.body?.candidates?.[0]?.finishReason === 'STOP' ? 'stop' : 'length',
        message: { role: 'assistant', content: extractText(result.body) }
      }],
      usage: {
        prompt_tokens: usage.promptTokenCount || 0,
        completion_tokens: usage.candidatesTokenCount || 0,
        total_tokens: usage.totalTokenCount || 0
      }
    });
  } catch (error) { next(error); }
});

router.get('/health', (req, res) => res.json({ status: 'UP', vendor: 'gemini' }));
router.get('/v1/web_search/health', (req, res) => res.json({ status: 'running', vendor: 'gemini' }));
module.exports = router;
module.exports._test = { toGeminiPayload, extractText, textParts };
