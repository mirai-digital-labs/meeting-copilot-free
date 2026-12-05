'use strict';
/**
 * Free AI Voice Calling Agent (Option 1).
 *
 * Listens to the remote caller via Speaker loopback, generates a short,
 * natural, human-sounding spoken reply grounded in the meeting Brief, and
 * synthesizes studio-quality speech (Gemini Flash Lite TTS / Groq Orpheus /
 * Browser fallback) that routes to VB-Cable or Speakers.
 */

const { askOnce, needsAnswer } = require('./brain');

const GEMINI_VOICES = [
  { id: 'Puck', label: 'Puck (Male, Friendly & Natural)' },
  { id: 'Charon', label: 'Charon (Male, Deep & Calm)' },
  { id: 'Fenrir', label: 'Fenrir (Male, Energetic)' },
  { id: 'Kore', label: 'Kore (Female, Clear & Professional)' },
  { id: 'Aoede', label: 'Aoede (Female, Warm & Natural)' },
  { id: 'Zephyr', label: 'Zephyr (Female, Bright)' },
];

const GROQ_VOICES = [
  { id: 'daniel', label: 'Daniel (Male, Natural - Orpheus)' },
  { id: 'austin', label: 'Austin (Male, American - Orpheus)' },
  { id: 'troy', label: 'Troy (Male, Calm - Orpheus)' },
  { id: 'tara', label: 'Tara (Female, Warm - Orpheus)' },
  { id: 'autumn', label: 'Autumn (Female, Clear - Orpheus)' },
  { id: 'diana', label: 'Diana (Female, Pro - Orpheus)' },
];

function buildBriefBlock(brief) {
  if (!brief) return '';
  return [
    brief.kind && `Call type: ${brief.kind}`,
    brief.company && `Caller/Company: ${brief.company}`,
    brief.role && `Your role: ${brief.role}`,
    brief.goal && `Goal of this call: ${brief.goal}`,
    brief.background && `FACTS, RATES & RULES (do NOT invent anything outside these):\n${brief.background}`,
  ].filter(Boolean).join('\n');
}

/**
 * Generate a short, natural human spoken reply for the Voice Agent.
 */
async function generateAgentReply(opts = {}, settings = {}) {
  const theySaid = String(opts.theySaid || '').trim();
  if (!theySaid || !needsAnswer(theySaid)) {
    return { ok: true, reply: '', skipped: true };
  }

  const agentName = (opts.agentName || 'Alex').trim();
  const agentRole = (opts.agentRole || 'Representative').trim();
  const extraRules = (opts.rules || '').trim();
  const briefBlock = buildBriefBlock(opts.brief);
  const history = Array.isArray(opts.history) ? opts.history.slice(-10) : [];

  const system = [
    `You are ${agentName}, a real human ${agentRole}, speaking live on a voice call.`,
    'SPEAKING STYLE:',
    '- Sound 100% human, natural, warm, and confident. Use everyday contractions (I\'m, we\'ll, you\'re, that\'s).',
    '- Keep every reply VERY short for real-time speech: 1 to 2 short sentences (under 35 words total).',
    '- NEVER use markdown, bullet points, asterisks, emojis, or stage directions.',
    '- NEVER say "As an AI" or reveal you are an assistant.',
    '- Stick strictly to the provided FACTS, RATES & RULES. Never invent prices, guarantees, or fake claims.',
    '- If the caller only said a tiny filler like "uh-huh" or "okay" that does not need a reply, output exactly: ---',
  ].join('\n');

  const convo = history.map((h) => `${h.role === 'agent' ? 'YOU' : 'CALLER'}: ${h.text}`).join('\n');
  const userPrompt = [
    briefBlock || 'General business call.',
    extraRules ? `\nEXTRA AGENT INSTRUCTIONS:\n${extraRules}` : '',
    convo ? `\nRECENT CALL HISTORY:\n${convo}` : '',
    `\nCALLER JUST SAID:\n"${theySaid}"`,
    '\nSpeak your natural 1-2 sentence response now:',
  ].filter(Boolean).join('\n');

  const r = await askOnce(system, userPrompt, {
    ...settings,
    maxTokens: 160,
    mockText: `Sure, I'd be happy to help with that. We keep things simple with a flat seven percent fee and no long-term contract.`,
  });
  if (!r.ok) return r;

  let text = String(r.text || '').trim().replace(/^["']|["']$/g, '');
  text = text.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
  if (!text || text === '---') return { ok: true, reply: '', skipped: true };
  return { ok: true, reply: text };
}

async function synthGemini(text, voice, apiKey) {
  if (!apiKey) return { ok: false, error: 'No Gemini API key configured.' };
  const voiceName = GEMINI_VOICES.some((v) => v.id === voice) ? voice : 'Puck';
  for (const model of ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
            },
          }),
          signal: AbortSignal.timeout(20000),
        },
      );
      if (!res.ok) continue;
      const j = await res.json();
      const part = j.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (part && part.data) {
        return { ok: true, engine: 'gemini', mime: part.mimeType || 'audio/wav', b64: part.data };
      }
    } catch { /* try next model */ }
  }
  return { ok: false, error: 'Gemini TTS unavailable right now.' };
}

async function synthGroqOrpheus(text, voice, apiKey) {
  if (!apiKey) return { ok: false, error: 'No Groq API key configured.' };
  const v = GROQ_VOICES.some((x) => x.id === voice) ? voice : 'daniel';
  try {
    const res = await fetch('https://api.groq.com/openai/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'canopylabs/orpheus-v1-english',
        input: text,
        voice: v,
        response_format: 'wav',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const msg = (await res.text()).slice(0, 180);
      return { ok: false, error: `Groq Orpheus (${res.status}): ${msg}` };
    }
    const ab = await res.arrayBuffer();
    return {
      ok: true,
      engine: 'groq',
      mime: 'audio/wav',
      b64: Buffer.from(ab).toString('base64'),
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * Synthesize human-like speech with automatic fallback.
 * Returns { ok: true, mime, b64 } or { ok: true, fallbackBrowser: true }.
 */
async function synthesizeSpeech(text, opts = {}, settings = {}) {
  const clean = String(text || '').trim();
  if (!clean) return { ok: false, error: 'Nothing to speak.' };
  if (settings.brain && settings.brain.mock) {
    return { ok: true, fallbackBrowser: true, engine: 'mock' };
  }

  const engine = (opts.ttsEngine || 'gemini').toLowerCase();
  if (engine === 'browser') {
    return { ok: true, fallbackBrowser: true, engine: 'browser' };
  }

  const brainCfg = settings.brain || {};
  const audioCloud = (settings.audio && settings.audio.cloud) || {};
  const brainKey = (brainCfg.openaiKey || '').trim();
  const cloudKey = (audioCloud.api_key || '').trim();

  const geminiKey = (brainCfg.provider || '').toLowerCase() === 'gemini'
    ? brainKey
    : (brainKey.startsWith('AIza') ? brainKey : '');
  const groqKey = cloudKey.startsWith('gsk_')
    ? cloudKey
    : (brainKey.startsWith('gsk_') ? brainKey : '');

  if (engine === 'groq') {
    const g = await synthGroqOrpheus(clean, opts.voice, groqKey);
    if (g.ok) return g;
    if (geminiKey) {
      const gm = await synthGemini(clean, opts.geminiFallbackVoice || 'Puck', geminiKey);
      if (gm.ok) return { ...gm, note: 'Groq Orpheus unavailable, used Gemini TTS.' };
    }
    return { ok: true, fallbackBrowser: true, engine: 'browser', note: g.error };
  }

  // Default: Gemini Human TTS -> Groq Orpheus -> Browser fallback
  if (geminiKey) {
    const gm = await synthGemini(clean, opts.voice, geminiKey);
    if (gm.ok) return gm;
  }
  if (groqKey) {
    const g = await synthGroqOrpheus(clean, 'daniel', groqKey);
    if (g.ok) return g;
  }
  return { ok: true, fallbackBrowser: true, engine: 'browser' };
}

module.exports = {
  GEMINI_VOICES,
  GROQ_VOICES,
  generateAgentReply,
  synthesizeSpeech,
};
