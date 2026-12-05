'use strict';
/**
 * Pro Outbound/Inbound AI Phone Calling Server (Twilio Media Streams).
 *
 * Bridges Twilio phone calls (<Connect><Stream>) to either:
 *   1) Free Low-Latency Pipeline: Pure-JS VAD + Barge-In -> Groq Whisper STT
 *      -> Gemini Flash Lite -> Gemini/Groq Human TTS -> 8 kHz mu-law stream.
 *   2) OpenAI Realtime Pipeline (optional): Native g711_ulaw pass-through
 *      to wss://api.openai.com/v1/realtime for ~0.4 s response latency.
 *
 * Also manages Twilio REST outbound calling, sequential cold-calling
 * campaigns with DNC opt-out protection, and post-call lead qualification.
 */

const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');

const { askOnce, parseJSON } = require('./brain');
const { transcribePracticeWav } = require('./practice');
const { generateAgentReply, synthesizeSpeech } = require('./voice-agent');
const { decodeMulawBuffer, mulaw8kToWav16k, wavToMulaw8k } = require('./mulaw');

const DATA_ROOT = path.join(__dirname, '..', '..', 'data');
const CALLS_FILE = path.join(DATA_ROOT, 'phone-calls.json');
const CONFIG_FILE = path.join(DATA_ROOT, 'phone-config.json');

const DEFAULT_PHONE_CFG = {
  port: 8900,
  mode: 'local',              // 'local' | 'external'
  externalUrl: '',            // e.g. https://my-agent.onrender.com (when mode='external')
  publicUrl: '',              // ngrok / cloudflared / deployed https URL for Twilio webhooks
  engine: 'free',             // 'free' (Groq+Gemini) | 'openai_realtime'
  openaiRealtimeKey: '',
  openaiRealtimeVoice: 'alloy',
  accountSid: '',
  authToken: '',
  fromNumber: '',
  agentName: 'Alex',
  agentRole: 'Senior Dispatch Representative',
  voice: 'Puck',
  ttsEngine: 'gemini',
  greeting: "Hello! This is Alex calling from dispatch. Do you have a quick minute?",
  rules: 'Keep answers under 2 sentences. Ask for MC number or email if interested. If they ask to stop calling, apologize politely and end.',
  useBrief: true,
  delayBetweenCallsSec: 8,
  dncNumbers: [],
};

function ensureDir() {
  if (!fs.existsSync(DATA_ROOT)) fs.mkdirSync(DATA_ROOT, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function getPhoneConfig() {
  return { ...DEFAULT_PHONE_CFG, ...readJson(CONFIG_FILE, {}) };
}

function savePhoneConfig(patch = {}) {
  ensureDir();
  const next = { ...getPhoneConfig(), ...patch };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function listCalls() {
  return readJson(CALLS_FILE, []);
}

function saveCallRecord(rec) {
  ensureDir();
  const list = listCalls();
  const idx = list.findIndex((c) => c.id === rec.id);
  if (idx >= 0) list[idx] = rec;
  else list.unshift(rec);
  fs.writeFileSync(CALLS_FILE, JSON.stringify(list.slice(0, 200), null, 2), 'utf8');
  return rec;
}

function clearCalls() {
  ensureDir();
  fs.writeFileSync(CALLS_FILE, '[]', 'utf8');
  return [];
}

function normalizePhone(num) {
  const s = String(num || '').trim().replace(/[\s()-]/g, '');
  if (!s) return '';
  return s.startsWith('+') ? s : '+' + s;
}

/** Qualify a completed call transcript into a structured lead record. */
async function qualifyCall(transcript, brief, settings = {}) {
  const body = (transcript || []).map((t) => `${t.role === 'them' ? 'CALLER' : 'AGENT'}: ${t.text}`).join('\n');
  if (!body.trim()) {
    return { interested: false, dnc: false, summary: 'No conversation recorded.', contactInfo: '', nextAction: 'Retry later' };
  }

  const system = 'You extract sales lead qualification details from a phone call transcript. Never invent details.';
  const user = [
    brief?.role ? `Agent role: ${brief.role}` : '',
    '',
    'CALL TRANSCRIPT:',
    body,
    '',
    'Return ONLY valid JSON (no code fence):',
    '{',
    '  "interested": true,',
    '  "dnc": false,',
    '  "summary": "1-2 sentence summary of what happened",',
    '  "contactInfo": "Any email, MC#, DOT#, or callback time mentioned (or empty string)",',
    '  "nextAction": "Recommended next step"',
    '}',
  ].filter(Boolean).join('\n');

  const r = await askOnce(system, user, {
    ...settings,
    maxTokens: 300,
    mockText: JSON.stringify({
      interested: true,
      dnc: false,
      summary: 'Caller asked about pricing and expressed interest in a one-week trial.',
      contactInfo: 'MC# requested via follow-up',
      nextAction: 'Send setup packet & onboarding email.',
    }),
  });
  if (!r.ok) {
    return { interested: false, dnc: false, summary: 'Call completed (summary unavailable).', contactInfo: '', nextAction: '' };
  }
  const parsed = parseJSON(r.text);
  return parsed || { interested: false, dnc: false, summary: String(r.text || '').slice(0, 200), contactInfo: '', nextAction: '' };
}

/** Place an outbound call via Twilio REST API (zero extra npm packages). */
async function placeTwilioCall({ accountSid, authToken, fromNumber, toNumber, publicUrl, leadName = '' }) {
  const sid = (accountSid || '').trim();
  const tok = (authToken || '').trim();
  const from = normalizePhone(fromNumber);
  const to = normalizePhone(toNumber);
  const base = String(publicUrl || '').trim().replace(/\/+$/, '');

  if (!sid || !tok) return { ok: false, error: 'Twilio Account SID and Auth Token are required.' };
  if (!from) return { ok: false, error: 'Twilio US Phone Number (+1...) is required.' };
  if (!to || !/^\+\d{7,15}$/.test(to)) return { ok: false, error: `Invalid target phone number: "${toNumber}"` };
  if (!/^https?:\/\//i.test(base)) {
    return { ok: false, error: 'Public Server URL (https://...) is required so Twilio can reach your server.' };
  }

  const twimlUrl = `${base}/twiml?direction=outbound&to=${encodeURIComponent(to)}&name=${encodeURIComponent(leadName || '')}`;
  const form = new URLSearchParams({
    To: to,
    From: from,
    Url: twimlUrl,
    Method: 'POST',
  });

  const auth = Buffer.from(`${sid}:${tok}`).toString('base64');
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const j = await res.json();
    if (!res.ok) {
      return { ok: false, error: j.message || `Twilio rejected call (${res.status}).` };
    }
    return { ok: true, callSid: j.sid, status: j.status, to };
  } catch (e) {
    return { ok: false, error: 'Could not reach Twilio API: ' + ((e && e.message) || e) };
  }
}

function buildTwimlXml(wsUrl, params = {}) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const paramTags = Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => `      <Parameter name="${esc(k)}" value="${esc(v)}" />`)
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <Stream url="${esc(wsUrl)}">`,
    paramTags,
    '    </Stream>',
    '  </Connect>',
    '</Response>',
  ].filter(Boolean).join('\n');
}

function rmsPcm16(pcm16) {
  if (!pcm16.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm16.length; i++) {
    const s = pcm16[i] / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / pcm16.length);
}

class PhoneAgentServer extends EventEmitter {
  constructor(getContextFn) {
    super();
    this.getContext = getContextFn; // () => { phoneCfg, appSettings, brief }
    this.http = null;
    this.wss = null;
    this.port = null;
    this.activeCalls = new Map();
    this.campaign = { running: false, stopRequested: false, total: 0, done: 0, current: null };
  }

  get running() {
    return !!this.http;
  }

  status() {
    return {
      running: this.running,
      port: this.port,
      activeCalls: this.activeCalls.size,
      campaign: { ...this.campaign },
    };
  }

  async start(port = 8900) {
    if (this.http) return { ok: true, port: this.port };
    const p = Number(port) || 8900;

    this.http = http.createServer((req, res) => this._handleHttp(req, res));
    this.wss = new WebSocket.Server({ noServer: true });

    this.http.on('upgrade', (req, socket, head) => {
      const u = new URL(req.url || '/', 'http://localhost');
      if (u.pathname === '/twilio-stream') {
        this.wss.handleUpgrade(req, socket, head, (ws) => this._handleTwilioWs(ws, req));
      } else {
        socket.destroy();
      }
    });

    this.wss.on('error', () => {});

    return new Promise((resolve) => {
      this.http.once('error', (err) => {
        this.http = null;
        this.wss = null;
        resolve({ ok: false, error: `Could not bind port ${p}: ${err.message}` });
      });
      this.http.listen(p, '0.0.0.0', () => {
        this.port = this.http.address().port;
        this.emit('status', this.status());
        resolve({ ok: true, port: this.port });
      });
    });
  }

  async stop() {
    this.stopCampaign();
    for (const call of this.activeCalls.values()) {
      try { call.cleanup(); } catch { /* ignore */ }
    }
    this.activeCalls.clear();
    if (this.wss) {
      try { this.wss.close(); } catch { /* ignore */ }
      this.wss = null;
    }
    if (this.http) {
      const h = this.http;
      this.http = null;
      this.port = null;
      await new Promise((r) => h.close(() => r()));
    }
    this.emit('status', this.status());
    return { ok: true };
  }

  _handleHttp(req, res) {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...this.status() }));
      return;
    }

    if (u.pathname === '/twiml') {
      const { phoneCfg } = this.getContext();
      const base = (phoneCfg.publicUrl || '').trim().replace(/\/+$/, '');
      const proto = req.headers['x-forwarded-proto'] === 'https' || /^https:/i.test(base) ? 'wss' : 'ws';
      const host = base ? base.replace(/^https?:\/\//i, '') : (req.headers.host || `localhost:${this.port}`);
      const wsUrl = `${proto}://${host}/twilio-stream`;
      const xml = buildTwimlXml(wsUrl, {
        direction: u.searchParams.get('direction') || 'inbound',
        to: u.searchParams.get('to') || '',
        name: u.searchParams.get('name') || '',
      });
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (u.pathname === '/api/calls' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(listCalls()));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  }

  _handleTwilioWs(ws) {
    const { phoneCfg } = this.getContext();
    if (phoneCfg.engine === 'openai_realtime' && (phoneCfg.openaiRealtimeKey || '').trim()) {
      this._runOpenAIRealtimeCall(ws, phoneCfg);
    } else {
      this._runFreePipelineCall(ws);
    }
  }

  /**
   * Free Low-Latency Pipeline:
   * Twilio 8kHz mu-law <-> Pure-JS VAD & Barge-In <-> Groq Whisper + Gemini + TTS.
   */
  _runFreePipelineCall(ws) {
    const call = {
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      streamSid: null,
      callSid: null,
      direction: 'inbound',
      remoteNumber: '',
      leadName: '',
      startedAt: new Date().toISOString(),
      transcript: [],
      sendingAudio: false,
      audioTimer: null,
      speechFrames: [],
      inSpeech: false,
      silenceMs: 0,
      bargeMs: 0,
      processing: false,
      closed: false,
      cleanup: () => {
        call.closed = true;
        if (call.audioTimer) { clearInterval(call.audioTimer); call.audioTimer = null; }
        call.sendingAudio = false;
      },
    };

    const stopPlayback = () => {
      if (call.audioTimer) { clearInterval(call.audioTimer); call.audioTimer = null; }
      call.sendingAudio = false;
      if (call.streamSid && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: 'clear', streamSid: call.streamSid }));
      }
    };

    const streamMulawToTwilio = (mulawBuf) => {
      stopPlayback();
      if (!call.streamSid || ws.readyState !== WebSocket.OPEN || !mulawBuf.length) return;
      call.sendingAudio = true;
      let offset = 0;
      const FRAME = 160; // 20 ms at 8000 Hz
      call.audioTimer = setInterval(() => {
        if (call.closed || ws.readyState !== WebSocket.OPEN || offset >= mulawBuf.length) {
          clearInterval(call.audioTimer);
          call.audioTimer = null;
          call.sendingAudio = false;
          return;
        }
        const chunk = mulawBuf.subarray(offset, offset + FRAME);
        offset += FRAME;
        ws.send(JSON.stringify({
          event: 'media',
          streamSid: call.streamSid,
          media: { payload: chunk.toString('base64') },
        }));
      }, 20);
    };

    const speakText = async (text) => {
      if (!text || call.closed) return;
      const { phoneCfg, appSettings } = this.getContext();
      call.transcript.push({ role: 'agent', text, at: Date.now() });
      this.emit('call:turn', { callId: call.id, role: 'agent', text });

      const tts = await synthesizeSpeech(text, {
        ttsEngine: phoneCfg.ttsEngine || 'gemini',
        voice: phoneCfg.voice || 'Puck',
      }, appSettings);

      if (call.closed || !tts.ok || !tts.b64) return;
      try {
        const mulaw = wavToMulaw8k(Buffer.from(tts.b64, 'base64'));
        streamMulawToTwilio(mulaw);
      } catch (e) {
        this.emit('log', `[phone] WAV->mulaw failed: ${e.message}`);
      }
    };

    const processUtterance = async (frames) => {
      if (call.processing || call.closed) return;
      call.processing = true;
      try {
        const { phoneCfg, appSettings, brief } = this.getContext();
        const wav = mulaw8kToWav16k(frames);
        const tr = await transcribePracticeWav(wav, brief?.terms || [], appSettings);
        if (!tr.ok || !tr.text) return;

        const callerText = tr.text.trim();
        call.transcript.push({ role: 'them', text: callerText, at: Date.now() });
        this.emit('call:turn', { callId: call.id, role: 'them', text: callerText });

        const history = call.transcript.slice(-10).map((t) => ({
          role: t.role === 'them' ? 'them' : 'agent',
          text: t.text,
        }));
        const rep = await generateAgentReply({
          agentName: phoneCfg.agentName,
          agentRole: phoneCfg.agentRole,
          rules: phoneCfg.rules,
          brief: phoneCfg.useBrief ? brief : null,
          theySaid: callerText,
          history: history.slice(0, -1),
        }, appSettings.brain);

        if (rep.ok && rep.reply && !rep.skipped) {
          await speakText(rep.reply);
        }
      } finally {
        call.processing = false;
      }
    };

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      if (msg.event === 'start' && msg.start) {
        call.streamSid = msg.start.streamSid;
        call.callSid = msg.start.callSid;
        const cp = msg.start.customParameters || {};
        call.direction = cp.direction || 'inbound';
        call.remoteNumber = cp.to || cp.from || '';
        call.leadName = cp.name || '';
        this.activeCalls.set(call.id, call);
        this.emit('status', this.status());
        this.emit('call:started', {
          id: call.id, callSid: call.callSid, direction: call.direction,
          remoteNumber: call.remoteNumber, leadName: call.leadName,
        });

        const { phoneCfg } = this.getContext();
        if (phoneCfg.greeting && phoneCfg.greeting.trim()) {
          await speakText(phoneCfg.greeting.trim());
        }
      } else if (msg.event === 'media' && msg.media && msg.media.payload) {
        const buf = Buffer.from(msg.media.payload, 'base64');
        const pcm = decodeMulawBuffer(buf);
        const rms = rmsPcm16(pcm);

        // Instant barge-in if caller interrupts while AI is speaking
        if (call.sendingAudio) {
          if (rms > 0.035) {
            call.bargeMs += 20;
            if (call.bargeMs >= 220) {
              stopPlayback();
              call.bargeMs = 0;
              call.inSpeech = true;
              call.speechFrames = [buf];
              call.silenceMs = 0;
            }
          } else {
            call.bargeMs = 0;
          }
          return;
        }

        if (rms > 0.018) {
          call.inSpeech = true;
          call.silenceMs = 0;
          call.speechFrames.push(buf);
        } else if (call.inSpeech) {
          call.speechFrames.push(buf);
          call.silenceMs += 20;
          if (call.silenceMs >= 680) {
            const frames = call.speechFrames;
            call.speechFrames = [];
            call.inSpeech = false;
            call.silenceMs = 0;
            // Require at least ~320 ms of audio (16 frames)
            if (frames.length >= 16) processUtterance(frames);
          }
        }
      } else if (msg.event === 'stop') {
        await this._finalizeCall(call);
      }
    });

    ws.on('close', () => { this._finalizeCall(call); });
  }

  /**
   * Optional OpenAI Realtime Pass-Through (~0.4 s latency, native g711_ulaw).
   */
  _runOpenAIRealtimeCall(twilioWs, phoneCfg) {
    const call = {
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      streamSid: null,
      callSid: null,
      direction: 'inbound',
      remoteNumber: '',
      leadName: '',
      startedAt: new Date().toISOString(),
      transcript: [],
      oaiWs: null,
      closed: false,
      cleanup: () => {
        call.closed = true;
        try { if (call.oaiWs) call.oaiWs.close(); } catch { /* ignore */ }
      },
    };

    const { brief } = this.getContext();
    const oai = new WebSocket('wss://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview', {
      headers: {
        Authorization: `Bearer ${phoneCfg.openaiRealtimeKey.trim()}`,
        'OpenAI-Beta': 'realtime=v1',
      },
    });
    call.oaiWs = oai;

    oai.on('open', () => {
      const instructions = [
        `You are ${phoneCfg.agentName || 'Alex'}, ${phoneCfg.agentRole || 'Representative'} on a live phone call.`,
        'Keep responses natural, friendly, and brief (1-2 sentences).',
        phoneCfg.useBrief && brief?.background ? `Facts & pricing:\n${brief.background}` : '',
        phoneCfg.rules || '',
      ].filter(Boolean).join('\n');

      oai.send(JSON.stringify({
        type: 'session.update',
        session: {
          turn_detection: { type: 'server_vad' },
          input_audio_format: 'g711_ulaw',
          output_audio_format: 'g711_ulaw',
          voice: phoneCfg.openaiRealtimeVoice || 'alloy',
          instructions,
          modalities: ['audio', 'text'],
          input_audio_transcription: { model: 'whisper-1' },
        },
      }));

      if (phoneCfg.greeting) {
        oai.send(JSON.stringify({
          type: 'response.create',
          response: { instructions: `Greet the caller by saying: "${phoneCfg.greeting}"` },
        }));
      }
    });

    oai.on('message', (raw) => {
      let ev;
      try { ev = JSON.parse(raw); } catch { return; }
      if (ev.type === 'response.audio.delta' && ev.delta && call.streamSid && twilioWs.readyState === WebSocket.OPEN) {
        twilioWs.send(JSON.stringify({
          event: 'media',
          streamSid: call.streamSid,
          media: { payload: ev.delta },
        }));
      } else if (ev.type === 'input_audio_buffer.speech_started' && call.streamSid && twilioWs.readyState === WebSocket.OPEN) {
        twilioWs.send(JSON.stringify({ event: 'clear', streamSid: call.streamSid }));
      } else if (ev.type === 'conversation.item.input_audio_transcription.completed' && ev.transcript) {
        call.transcript.push({ role: 'them', text: ev.transcript, at: Date.now() });
        this.emit('call:turn', { callId: call.id, role: 'them', text: ev.transcript });
      } else if (ev.type === 'response.audio_transcript.done' && ev.transcript) {
        call.transcript.push({ role: 'agent', text: ev.transcript, at: Date.now() });
        this.emit('call:turn', { callId: call.id, role: 'agent', text: ev.transcript });
      }
    });

    twilioWs.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.event === 'start' && msg.start) {
        call.streamSid = msg.start.streamSid;
        call.callSid = msg.start.callSid;
        const cp = msg.start.customParameters || {};
        call.direction = cp.direction || 'inbound';
        call.remoteNumber = cp.to || cp.from || '';
        call.leadName = cp.name || '';
        this.activeCalls.set(call.id, call);
        this.emit('status', this.status());
      } else if (msg.event === 'media' && msg.media && oai.readyState === WebSocket.OPEN) {
        oai.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: msg.media.payload }));
      } else if (msg.event === 'stop') {
        this._finalizeCall(call);
      }
    });

    twilioWs.on('close', () => { this._finalizeCall(call); });
  }

  async _finalizeCall(call) {
    if (call.closed && !this.activeCalls.has(call.id)) return;
    call.cleanup();
    this.activeCalls.delete(call.id);
    this.emit('status', this.status());

    const { appSettings, brief } = this.getContext();
    const qual = await qualifyCall(call.transcript, brief, appSettings.brain);
    if (qual.dnc && call.remoteNumber) {
      const cfg = getPhoneConfig();
      const set = new Set(cfg.dncNumbers || []);
      set.add(normalizePhone(call.remoteNumber));
      savePhoneConfig({ dncNumbers: [...set] });
    }

    const rec = saveCallRecord({
      id: call.id,
      callSid: call.callSid,
      direction: call.direction,
      remoteNumber: call.remoteNumber || 'Caller',
      leadName: call.leadName || '',
      startedAt: call.startedAt,
      endedAt: new Date().toISOString(),
      transcript: call.transcript,
      ...qual,
    });
    this.emit('call:ended', rec);
  }

  /** Simulate a full AI phone call locally without Twilio (for testing & demo). */
  async simulateCall({ remoteNumber = '+15550199', leadName = 'Demo Carrier', callerQuestion = 'How much commission do you charge and is there a contract?' } = {}) {
    const { phoneCfg, appSettings, brief } = this.getContext();
    const transcript = [];
    if (phoneCfg.greeting) transcript.push({ role: 'agent', text: phoneCfg.greeting, at: Date.now() });
    transcript.push({ role: 'them', text: callerQuestion, at: Date.now() });

    const rep = await generateAgentReply({
      agentName: phoneCfg.agentName,
      agentRole: phoneCfg.agentRole,
      rules: phoneCfg.rules,
      brief: phoneCfg.useBrief ? brief : null,
      theySaid: callerQuestion,
      history: transcript.slice(0, 1),
    }, appSettings.brain);

    if (!rep.ok) return rep;
    if (rep.reply) transcript.push({ role: 'agent', text: rep.reply, at: Date.now() });

    const qual = await qualifyCall(transcript, brief, appSettings.brain);
    const rec = saveCallRecord({
      id: `sim-${Date.now()}`,
      callSid: 'SIMULATED',
      direction: 'simulated',
      remoteNumber,
      leadName,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      transcript,
      ...qual,
    });
    this.emit('call:ended', rec);
    return { ok: true, record: rec };
  }

  /** Sequential outbound campaign runner with DNC protection. */
  async startCampaign(leads = []) {
    if (this.campaign.running) return { ok: false, error: 'A campaign is already running.' };
    if (!this.running) return { ok: false, error: 'Start the Phone Server first.' };

    const clean = leads
      .map((l) => ({ number: normalizePhone(l.number), name: (l.name || '').trim() }))
      .filter((l) => /^\+\d{7,15}$/.test(l.number));

    if (!clean.length) return { ok: false, error: 'Add at least one valid phone number (e.g. +15551234567).' };

    this.campaign = { running: true, stopRequested: false, total: clean.length, done: 0, current: null };
    this.emit('status', this.status());

    (async () => {
      for (const lead of clean) {
        if (this.campaign.stopRequested) break;
        const { phoneCfg } = this.getContext();
        const dnc = new Set((phoneCfg.dncNumbers || []).map(normalizePhone));
        if (dnc.has(lead.number)) {
          this.campaign.done += 1;
          this.emit('campaign:log', `Skipped DNC number: ${lead.number}`);
          continue;
        }

        this.campaign.current = `${lead.number}${lead.name ? ' (' + lead.name + ')' : ''}`;
        this.emit('status', this.status());

        const r = await placeTwilioCall({
          accountSid: phoneCfg.accountSid,
          authToken: phoneCfg.authToken,
          fromNumber: phoneCfg.fromNumber,
          toNumber: lead.number,
          publicUrl: phoneCfg.publicUrl,
          leadName: lead.name,
        });

        this.campaign.done += 1;
        this.emit('campaign:log', r.ok
          ? `Dialed ${lead.number} (${r.callSid})`
          : `Failed ${lead.number}: ${r.error}`);

        // Wait until active call finishes (up to 4 min) + cooldown
        const waitStart = Date.now();
        while (!this.campaign.stopRequested && this.activeCalls.size > 0 && Date.now() - waitStart < 240000) {
          await new Promise((x) => setTimeout(x, 1000));
        }
        const gap = Math.max(2, Number(phoneCfg.delayBetweenCallsSec) || 8) * 1000;
        if (!this.campaign.stopRequested && this.campaign.done < this.campaign.total) {
          await new Promise((x) => setTimeout(x, gap));
        }
      }
      this.campaign.running = false;
      this.campaign.current = null;
      this.emit('status', this.status());
    })();

    return { ok: true, total: clean.length };
  }

  stopCampaign() {
    this.campaign.stopRequested = true;
    this.campaign.running = false;
    this.campaign.current = null;
    this.emit('status', this.status());
    return { ok: true };
  }
}

module.exports = {
  PhoneAgentServer,
  getPhoneConfig,
  savePhoneConfig,
  listCalls,
  clearCalls,
  placeTwilioCall,
  qualifyCall,
  buildTwimlXml,
};

// Standalone cloud deployment entrypoint (`PORT=8900 node src/main/phone-server.js`)
if (require.main === module) {
  const store = require('./store');
  const srv = new PhoneAgentServer(() => ({
    phoneCfg: {
      ...getPhoneConfig(),
      publicUrl: process.env.PUBLIC_URL || getPhoneConfig().publicUrl,
      accountSid: process.env.TWILIO_ACCOUNT_SID || getPhoneConfig().accountSid,
      authToken: process.env.TWILIO_AUTH_TOKEN || getPhoneConfig().authToken,
      fromNumber: process.env.TWILIO_FROM_NUMBER || getPhoneConfig().fromNumber,
    },
    appSettings: store.getSettings(),
    brief: null,
  }));
  const port = Number(process.env.PORT) || getPhoneConfig().port || 8900;
  srv.start(port).then((r) => {
    if (!r.ok) { console.error(r.error); process.exit(1); }
    console.log(`[phone-server] listening on http://0.0.0.0:${r.port}`);
  });
}
