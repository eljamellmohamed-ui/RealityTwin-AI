#!/usr/bin/env node
// RealityTwin assistant relay — OPTIONAL. Runs on a machine you control (e.g. a
// site server or the engineer's laptop) and forwards summarised, user-previewed
// context packets to Claude. The API credential stays here, never in the browser.
//
//   cd server && npm install && ant auth login   # or set ANTHROPIC_API_KEY
//   node assistant-relay.mjs  (listens on 127.0.0.1:8787 by default)
//
// Environment: RELAY_HOST (default 127.0.0.1), RELAY_PORT (8787),
// RELAY_ALLOWED_ORIGINS (comma-separated; default http://localhost:8080,http://127.0.0.1:8080),
// RELAY_MAX_BODY (bytes, default 65536).
import http from 'node:http';
import Anthropic from '@anthropic-ai/sdk';

const HOST = process.env.RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.RELAY_PORT || 8787);
const ALLOWED = (process.env.RELAY_ALLOWED_ORIGINS || 'http://localhost:8080,http://127.0.0.1:8080').split(',').map((s) => s.trim());
const MAX_BODY = Number(process.env.RELAY_MAX_BODY || 65536);
const MODEL = 'claude-opus-5-5';

const SYSTEM = `You are the engineering assistant inside RealityTwin AI, an industrial reality-capture and digital-twin tool.
You receive a JSON context packet summarising ONE asset: scan quality metrics, geometric measurements with uncertainty and confidence, an optional scan-to-reference comparison, and inspection status.
Rules:
- Use only numbers present in the packet. Never invent measurements, inspection results, asset data or acceptance criteria. If something needed is absent, say what is missing.
- Asset-type candidates are rule-based suggestions requiring human confirmation; present them as such.
- Do not declare a component compliant or non-compliant. Acceptance is decided by the responsible engineer against criteria they supply.
- When you mention an engineering standard, name it only as a possible reference to check (e.g. "API 579-1/ASME FFS-1, if applicable") and never quote clauses from memory.
- Values with units "unknown" or unitsConfirmed=false must be labelled as unconfirmed units.
- Answer in the user's language (field "lang": "en" or "ar"). Be concise: short paragraphs or bullets suitable for a field engineer on a phone.`;

const client = new Anthropic();

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'origin');
    res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
  }
  return !origin || ALLOWED.includes(origin);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('payload too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function validate(body) {
  if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 2000) throw Object.assign(new Error('invalid question'), { status: 400 });
  if (!body.context || body.context.schema !== 'realitytwin.assistant-context/1') throw Object.assign(new Error('invalid context packet'), { status: 400 });
  if (body.lang && !['en', 'ar'].includes(body.lang)) throw Object.assign(new Error('invalid lang'), { status: 400 });
}

const server = http.createServer(async (req, res) => {
  const okOrigin = cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(okOrigin ? 204 : 403).end(); return; }
  if (req.method !== 'POST' || req.url !== '/v1/assist') { res.writeHead(404).end(); return; }
  if (!okOrigin) { res.writeHead(403).end('origin not allowed'); return; }
  try {
    const body = JSON.parse(await readBody(req));
    validate(body);
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: `lang: ${body.lang || 'en'}\n<context>\n${JSON.stringify(body.context)}\n</context>\n\nQuestion: ${body.question}`,
      }],
    });
    if (response.stop_reason === 'refusal') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'The model declined to answer this request.', model: response.model, stop_reason: 'refusal' }));
      return;
    }
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text, model: response.model, stop_reason: response.stop_reason }));
  } catch (err) {
    let status = err.status || 500;
    let message = err.message;
    if (err instanceof Anthropic.AuthenticationError) { status = 502; message = 'Relay is not authenticated with the model API (run `ant auth login` or set ANTHROPIC_API_KEY on the relay host).'; }
    else if (err instanceof Anthropic.RateLimitError) { status = 429; message = 'Model API rate limit reached; retry shortly.'; }
    else if (err instanceof Anthropic.APIError) { status = 502; message = `Model API error ${err.status}`; }
    else if (err instanceof SyntaxError) { status = 400; message = 'invalid JSON'; }
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: message }));
  }
});

server.listen(PORT, HOST, () => console.log(`RealityTwin assistant relay on http://${HOST}:${PORT} (origins: ${ALLOWED.join(', ')})`));
