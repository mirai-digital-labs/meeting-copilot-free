'use strict';
/**
 * AI Client Practice Mode, Guided Beginner Bootcamp & Pronunciation Coach.
 *
 * Completely independent of the live call pipeline (`engine.py` / `Brain`).
 * Step 1: AI Coach briefing (reads main Brief, or asks user in Roman Urdu).
 * Step 2: Word-by-word & short-sentence listening + speaking drills.
 * Step 3: Live AI Client voice call + instant coach + end-of-call scorecard.
 */

const { askOnce, parseJSON } = require('./brain');

const SCENARIOS = {
  brief: {
    label: 'Use current meeting Brief',
    context: '',
  },
  truck_dispatch: {
    label: 'Truck Dispatching (US Owner-Operator)',
    context:
      'You are a US owner-operator running a 53ft Dry Van / Reefer truck. You are cautious about dispatchers, want to know commission %, forced dispatch policy, target RPM, and required documents (MC, COI, W-9).',
  },
  freelance_tech: {
    label: 'Freelance Web / AI Project (US/UK Client)',
    context:
      'You are an overseas startup founder hiring a freelancer for a web/AI build. You ask about relevant experience, timeline, pricing, and how they handle revisions and communication.',
  },
  sales_agency: {
    label: 'Digital Marketing / Agency Discovery Call',
    context:
      'You are a small business owner in the US/UK looking for leads or marketing help. You ask about ROI, monthly retainer, lock-in contracts, and proof of past results.',
  },
  job_interview: {
    label: 'Remote International Job Interview',
    context:
      'You are an international hiring manager interviewing a candidate for a remote role. You ask about their background, a tough problem they solved, availability in your time zone, and expected compensation.',
  },
  custom: {
    label: 'Custom scenario',
    context: '',
  },
};

const DIFFICULTIES = {
  friendly: 'Warm, patient, speaks clearly, asks straightforward questions.',
  normal: 'Realistic business client: polite, direct, asks normal follow-ups on price and process.',
  tough: 'Tough negotiator: pushes back on price/rates, asks for discounts, tests confidence.',
  skeptical: 'Busy and skeptical: has had bad experiences before ("I already have someone"), needs clear value.',
};

const ACCENTS = {
  US: 'American English phrasing and business idioms (natural US client style).',
  UK: 'British English phrasing and polite business tone.',
  International: 'Clear, standard international business English.',
};

function briefSummary(brief) {
  if (!brief) return '';
  return [
    brief.kind && `Meeting type: ${brief.kind}`,
    brief.company && `Client/Company: ${brief.company}`,
    brief.role && `User role: ${brief.role}`,
    brief.otherSide && `Client persona: ${brief.otherSide}`,
    brief.goal && `User goal: ${brief.goal}`,
    brief.background && `User prepared material / rates / script:\n${brief.background}`,
  ].filter(Boolean).join('\n');
}

function scenarioContext(opts, brief) {
  const key = opts.scenario || 'brief';
  const parts = [];
  if (key === 'brief') {
    const b = briefSummary(brief);
    parts.push(b || SCENARIOS.freelance_tech.context);
  } else if (SCENARIOS[key] && SCENARIOS[key].context) {
    parts.push(SCENARIOS[key].context);
    const b = briefSummary(brief);
    if (b) parts.push('\nUser brief details (if relevant):\n' + b);
  }
  if (opts.coachContext && opts.coachContext.trim()) {
    parts.push('User coaching briefing:\n' + opts.coachContext.trim());
  }
  if (opts.customContext && opts.customContext.trim()) {
    parts.push('Custom scenario details:\n' + opts.customContext.trim());
  }
  return parts.join('\n');
}

/**
 * Step 1 -> Step 2: Build a beginner-friendly Word + Sentence lesson plan
 * tailored to the user's field, rates, and English level.
 */
const LESSON_DAYS = {
  1: 'Day 1: Greeting, Self-Introduction & Explaining Your Services',
  2: 'Day 2: Pricing, Rates, Commission & Payment Terms',
  3: 'Day 3: Handling Client Doubts, Trust & Required Documents',
  4: 'Day 4: Tough Negotiation, Discounts, Follow-up & Closing the Deal',
  5: 'Day 5+: Advanced Industry Vocabulary, Edge Cases & Confidence',
};

async function practiceBuildLesson(opts = {}, brief = null, settings = {}) {
  const bText = briefSummary(brief);
  const userField = (opts.userField || '').trim();
  const userOffer = (opts.userOffer || '').trim();
  const level = opts.level || 'beginner';
  const dayNum = Math.max(1, parseInt(opts.day || '1', 10) || 1);
  const dayFocus = LESSON_DAYS[dayNum] || `Batch ${dayNum}: Fresh Industry Vocabulary & Real Client Questions`;
  const exclude = Array.isArray(opts.excludeWords) ? opts.excludeWords.filter(Boolean).slice(0, 60) : [];
  const preset = (SCENARIOS[opts.scenario] && SCENARIOS[opts.scenario].context) || '';

  const system = [
    'You are a patient, practical English Speaking & Pronunciation Coach for Urdu-speaking beginners who barely speak English yet.',
    'Your job is to prepare them step-by-step for an international client call in their exact field.',
    '1) Pick 12 to 15 essential and tricky English words/terms used in that field for this lesson day.',
    '2) Write 8 VERY simple, short spoken sentences (5 to 11 words each) using those words and the user\'s real prices/details.',
    '3) Give crystal-clear Roman Urdu meanings and easy-to-read Roman phonetic pronunciations (e.g. "negotiate" -> "ni-go-shee-ayt").',
    '4) Keep every tipRoman short (under 10 words) so the JSON stays compact and fast.',
  ].join('\n');

  const userPrompt = [
    'USER DETAILS:',
    bText ? `Main Brief:\n${bText}\n` : '(Main Brief is empty)',
    userField ? `User field/work (may be Roman Urdu): ${userField}` : '',
    userOffer ? `User rates/offer/notes (may be Roman Urdu): ${userOffer}` : '',
    preset ? `Selected preset context: ${preset}` : '',
    `English level: ${level}`,
    `Lesson Day / Batch focus: ${dayFocus}`,
    exclude.length ? `Do NOT repeat these already-practiced words: ${exclude.join(', ')}` : '',
    '',
    'Return ONLY valid JSON (no markdown code fence) with this exact shape:',
    '{',
    '  "detectedField": "Short name of field e.g. Truck Dispatching",',
    '  "dayTitle": "Short title of this Day/Batch",',
    '  "welcomeRoman": "1 encouraging sentence in Roman Urdu explaining what we will practice in this batch",',
    '  "updatedBriefContext": "Clean English summary of the user\'s role, field, and prices/offers to use in the live client call",',
    '  "words": [',
    '    {',
    '      "word": "negotiate",',
    '      "phonetic": "ni-go-shee-ayt",',
    '      "meaningRoman": "Rate par baat-cheet karna",',
    '      "tipRoman": "Aakhir mein ayt saaf bolein"',
    '    }',
    '  ],',
    '  "sentences": [',
    '    {',
    '      "english": "We charge seven percent per load.",',
    '      "phonetic": "wee charj sev-en per-sent per load",',
    '      "meaningRoman": "Hum har load par saat feesad charge karte hain.",',
    '      "focusWord": "percent"',
    '    }',
    '  ]',
    '}',
  ].filter(Boolean).join('\n');

  const mockWords = [
    { word: 'dispatcher', phonetic: 'dis-pach-er', meaningRoman: 'Loads dhundne aur book karne wala', tipRoman: 'Beech mein "pach" saaf bolein' },
    { word: 'commission', phonetic: 'kuh-mish-un', meaningRoman: 'Har load par percentage fee', tipRoman: 'Shuru mein halka "kuh" bolein' },
    { word: 'negotiate', phonetic: 'ni-go-shee-ayt', meaningRoman: 'Rate barhane ki baat karna', tipRoman: '4 hisson mein bolein: ni-go-shee-ayt' },
    { word: 'authority', phonetic: 'uh-thor-uh-tee', meaningRoman: 'MC authority / kaam ka license', tipRoman: '"thor" par zor dein' },
    { word: 'contract', phonetic: 'kon-trakt', meaningRoman: 'Paband karne wala muahida', tipRoman: '"kon" aur "trakt" saaf bolein' },
    { word: 'detention', phonetic: 'di-ten-shun', meaningRoman: 'Intezar ke extra paise', tipRoman: 'Aakhir mein "shun" bolein' },
    { word: 'layover', phonetic: 'lay-oh-ver', meaningRoman: 'Ek din rukne ka extra charge', tipRoman: 'Dono hissay alag saaf bolein' },
    { word: 'available', phonetic: 'uh-vay-luh-bul', meaningRoman: 'Free ya dastiyab hona', tipRoman: '"vay" ko thora lamba bolein' },
    { word: 'insurance', phonetic: 'in-shoor-uns', meaningRoman: 'Cargo aur liability bima', tipRoman: '"shoor" saaf bolein' },
    { word: 'factoring', phonetic: 'fak-tuh-ring', meaningRoman: 'Fori payment dilwane wali company', tipRoman: 'Teeno hissay barabar bolein' },
    { word: 'confirmation', phonetic: 'kon-fer-may-shun', meaningRoman: 'Load pakka hone ka kagaz', tipRoman: '"may-shun" par zor dein' },
    { word: 'schedule', phonetic: 'skej-ool', meaningRoman: 'Pickup aur delivery ka waqt', tipRoman: '"skej" se shuru karein' },
  ];
  const mockSentences = [
    { english: 'Hello, I am an independent truck dispatcher.', phonetic: 'hel-lo, ai am an in-di-pen-dent truk dis-pach-er', meaningRoman: 'Salam, main ek independent truck dispatcher hoon.', focusWord: 'dispatcher' },
    { english: 'We charge seven percent per load.', phonetic: 'wee charj sev-en per-sent per load', meaningRoman: 'Hum har load par saat feesad lete hain.', focusWord: 'commission' },
    { english: 'There is no long contract.', phonetic: 'dair iz no long kon-trakt', meaningRoman: 'Koi lamba contract nahi hai.', focusWord: 'contract' },
    { english: 'I negotiate the best rate for you.', phonetic: 'ai ni-go-shee-ayt da best rayt for yoo', meaningRoman: 'Main aapke liye sabse achha rate negotiate karta hoon.', focusWord: 'negotiate' },
    { english: 'You only pay after delivery.', phonetic: 'yoo own-lee pay af-ter di-liv-uh-ree', meaningRoman: 'Aap sirf delivery ke baad payment karte hain.', focusWord: 'available' },
    { english: 'Please send your active authority and insurance.', phonetic: 'pleez send yor ak-tiv uh-thor-uh-tee and in-shoor-uns', meaningRoman: 'Apni active authority aur insurance bhej dein.', focusWord: 'authority' },
    { english: 'I will also handle detention and layover.', phonetic: 'ai wil awl-so han-dul di-ten-shun and lay-oh-ver', meaningRoman: 'Main detention aur layover bhi handle karoon ga.', focusWord: 'detention' },
    { english: 'You approve every load before I book it.', phonetic: 'yoo uh-proov ev-ree load bi-for ai buk it', meaningRoman: 'Book karne se pehle har load aap approve karte hain.', focusWord: 'confirmation' },
  ];

  const r = await askOnce(system, userPrompt, {
    ...settings,
    maxTokens: 3200,
    mockText: JSON.stringify({
      detectedField: userField || 'Truck Dispatching',
      dayTitle: dayFocus,
      welcomeRoman: 'Is lesson mein hum 12 zaroori alfaaz aur 8 chhote jumlay bolne ki practice karein ge.',
      updatedBriefContext: userOffer || 'Independent service provider offering clear communication and fair pricing.',
      words: mockWords,
      sentences: mockSentences,
    }),
  });
  if (!r.ok) return r;

  const parsed = parseJSON(r.text);
  if (!parsed || !Array.isArray(parsed.words) || !Array.isArray(parsed.sentences)) {
    return { ok: false, error: 'Could not build lesson plan. Please try again.' };
  }
  return { ok: true, lesson: parsed };
}

/**
 * Run one turn of the practice call (Step 3).
 * When `userText` is empty/null, generates the client's opening greeting/question.
 */
async function practiceTurn(opts = {}, brief = null, settings = {}) {
  const difficulty = DIFFICULTIES[opts.difficulty] || DIFFICULTIES.normal;
  const accent = ACCENTS[opts.clientAccent] || ACCENTS.US;
  const context = scenarioContext(opts, brief);
  const history = Array.isArray(opts.history) ? opts.history.slice(-12) : [];
  const userText = (opts.userText || '').trim();
  const isOpening = !userText;

  const system = [
    'You are BOTH:',
    '1) A realistic international client in a live voice call roleplay.',
    '2) A kind, practical English Speaking & Pronunciation Coach for a beginner whose native language is Urdu.',
    '',
    'CLIENT ROLE RULES:',
    `- Style: ${accent}`,
    `- Difficulty: ${difficulty}`,
    '- Speak naturally in 1 to 2 short spoken sentences. Never use markdown, bullet points, or emojis in clientReply.',
    '- Stay completely in character as the client. Ask one clear question or pushback per turn.',
    '',
    'COACH RULES (for beginner speakers):',
    '- Keep betterEnglish and nextHint.easyEnglish VERY simple, short (1-2 natural spoken sentences), and easy to pronounce.',
    '- Write Roman Urdu explanations in plain, friendly Pakistani Roman Urdu (e.g. "Aap ne baat sahi ki, bas isay thora chhota bolein").',
    '- For pronunciationTips and nextHint.pronunciation, break tricky English words into easy-to-read Roman syllable phonetics (e.g. "negotiate" -> "ni-go-shee-ayt", "authority" -> "uh-thor-uh-tee").',
    '- Use facts/prices from the User brief if available; never invent fake company promises.',
  ].join('\n');

  const convo = history.map((h) => `${h.role === 'client' ? 'CLIENT' : 'USER'}: ${h.text}`).join('\n');

  const userPrompt = [
    'SCENARIO / BRIEF:',
    context || 'General freelance client discovery call.',
    '',
    convo ? `CONVERSATION SO FAR:\n${convo}\n` : '',
    isOpening
      ? 'Start the call now as the client: greet briefly and ask your opening question.'
      : `USER JUST SAID (via speech-to-text):\n"${userText}"\n\nEvaluate the user's reply as the coach, then respond in character as the client to keep the call moving.`,
    '',
    'Return ONLY valid JSON (no markdown code fence) with this exact shape:',
    '{',
    '  "clientReply": "1-2 natural spoken sentences from the client",',
    '  "clientRomanHint": "Short Roman Urdu translation/meaning of clientReply",',
    isOpening ? '  "coach": null,' : [
      '  "coach": {',
      '    "clarityScore": 8,',
      '    "summaryRoman": "1-2 short sentences in Roman Urdu reviewing their answer",',
      '    "betterEnglish": "Simple, natural 1-2 sentence version of what the user tried to say",',
      '    "betterRoman": "Roman Urdu meaning of betterEnglish",',
      '    "pronunciationTips": [',
      '      {"word": "example", "phonetic": "ig-zam-pul", "tipRoman": "short Roman Urdu tip"}',
      '    ]',
      '  },',
    ].join('\n'),
    '  "nextHint": {',
    '    "easyEnglish": "Simple 1-2 line spoken English reply the user could say next to answer clientReply",',
    '    "romanMeaning": "Roman Urdu meaning of easyEnglish",',
    '    "pronunciation": [',
    '      {"word": "example", "phonetic": "ig-zam-pul"}',
    '    ]',
    '  }',
    '}',
  ].filter(Boolean).join('\n');

  const mockReply = {
    clientReply: isOpening
      ? 'Hi there, thanks for hopping on. Quick question, how does your pricing work and what do you need from me to start?'
      : 'Got it, 7% sounds fair. Do you lock drivers into a long contract or can I try it for one week first?',
    clientRomanHint: isOpening
      ? 'Client pooch raha hai ke aapke charges kya hain aur kaam shuru karne ke liye kya chahiye?'
      : 'Client pooch raha hai ke kya koi lamba contract hai ya ek hafte ka trial mil sakta hai?',
    coach: isOpening ? null : {
      clarityScore: 8,
      summaryRoman: 'Aapka jawab clear tha, bas thora aur confident aur chhota rakhein.',
      betterEnglish: 'We charge a flat 7% per load, and you only pay after delivery.',
      betterRoman: 'Hum har load ka 7% lete hain, aur payment delivery ke baad hoti hai.',
      pronunciationTips: [
        { word: 'delivery', phonetic: 'di-liv-uh-ree', tipRoman: 'Shuru mein "di" halka bolein' },
      ],
    },
    nextHint: {
      easyEnglish: 'There is no contract. You can try us for one week and stop anytime.',
      romanMeaning: 'Koi contract nahi hai. Aap ek hafta try kar sakte hain aur kabhi bhi band kar sakte hain.',
      pronunciation: [
        { word: 'contract', phonetic: 'kon-trakt' },
        { word: 'anytime', phonetic: 'en-ee-time' },
      ],
    },
  };

  const r = await askOnce(system, userPrompt, {
    ...settings,
    mockText: JSON.stringify(mockReply),
  });
  if (!r.ok) return r;

  const parsed = parseJSON(r.text);
  if (!parsed || !parsed.clientReply) {
    return {
      ok: true,
      turn: {
        clientReply: String(r.text || '').trim() || 'Could you tell me a bit more about your service and pricing?',
        clientRomanHint: '',
        coach: null,
        nextHint: null,
      },
    };
  }
  return { ok: true, turn: parsed };
}

/**
 * Generate the end-of-call Practice Scorecard.
 */
async function practiceReport(opts = {}, brief = null, settings = {}) {
  const history = Array.isArray(opts.history) ? opts.history : [];
  if (!history.some((h) => h.role === 'user')) {
    return { ok: false, error: 'Speak or send at least one reply before generating a report.' };
  }

  const convo = history.map((h) => `${h.role === 'client' ? 'CLIENT' : 'USER'}: ${h.text}`).join('\n');
  const system =
    'You are an encouraging English Call & Pronunciation Coach for Urdu-speaking beginners. ' +
    'Give honest, actionable scores and simple spoken English corrections.';

  const userPrompt = [
    'PRACTICE CALL TRANSCRIPT:',
    convo,
    '',
    briefSummary(brief) ? `USER BRIEF:\n${briefSummary(brief)}\n` : '',
    opts.coachContext ? `USER COACHING BRIEFING:\n${opts.coachContext}\n` : '',
    'Return ONLY valid JSON (no markdown code fence) with this exact shape:',
    '{',
    '  "overallScore": 7,',
    '  "scores": {"fluency": 7, "pronunciation": 7, "confidence": 8, "persuasion": 7},',
    '  "strengthsRoman": ["Short strength in Roman Urdu"],',
    '  "mistakes": [',
    '    {"youSaid": "...", "betterEnglish": "Simple natural 1-2 line English", "romanWhy": "Short Roman Urdu reason"}',
    '  ],',
    '  "wordsToPractice": [',
    '    {"word": "negotiate", "phonetic": "ni-go-shee-ayt", "tipRoman": "How to pronounce clearly"}',
    '  ],',
    '  "nextGoalRoman": "One clear practical tip for the next practice call"',
    '}',
  ].filter(Boolean).join('\n');

  const r = await askOnce(system, userPrompt, {
    ...settings,
    mockText: JSON.stringify({
      overallScore: 8,
      scores: { fluency: 8, pronunciation: 7, confidence: 8, persuasion: 8 },
      strengthsRoman: ['Aapne rate aur trial ki baat bilkul seedhe aur clear tareeqe se ki.'],
      mistakes: [],
      wordsToPractice: [{ word: 'negotiate', phonetic: 'ni-go-shee-ayt', tipRoman: 'Aaram se 4 hisson mein bolein' }],
      nextGoalRoman: 'Agli practice mein Tough Negotiator mode try karein.',
    }),
  });
  if (!r.ok) return r;

  const parsed = parseJSON(r.text);
  if (!parsed) return { ok: false, error: 'Could not parse practice report.' };
  return { ok: true, report: parsed };
}

/**
 * Transcribe a recorded practice WAV clip using Groq Whisper (or OpenAI Whisper).
 */
async function transcribePracticeWav(wavBytes, terms = [], settings = {}) {
  const audioCloud = (settings.audio && settings.audio.cloud) || {};
  const brainCfg = settings.brain || {};
  const cloudKey = (audioCloud.api_key || '').trim();
  const brainKey = (brainCfg.openaiKey || '').trim();

  let provider = (audioCloud.provider || '').toLowerCase();
  let apiKey = cloudKey;

  if (cloudKey.startsWith('gsk_')) {
    provider = 'groq';
  } else if (!apiKey && brainKey.startsWith('gsk_')) {
    provider = 'groq';
    apiKey = brainKey;
  } else if (!apiKey && brainKey.startsWith('sk-')) {
    provider = 'openai';
    apiKey = brainKey;
  }

  if (!apiKey || !['groq', 'openai'].includes(provider)) {
    return {
      ok: false,
      error: 'Practice voice transcription needs a free Groq API key (gsk_...) in Settings -> Cloud speech API key.',
    };
  }

  const endpoint = provider === 'groq'
    ? 'https://api.groq.com/openai/v1/audio/transcriptions'
    : 'https://api.openai.com/v1/audio/transcriptions';
  const model = provider === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1';

  const buf = Buffer.from(wavBytes);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const form = new FormData();
      form.append('model', model);
      form.append('language', (settings.audio && settings.audio.language) || 'en');
      form.append('response_format', 'json');
      if (terms && terms.length) {
        form.append('prompt', terms.slice(0, 40).join(', '));
      }
      form.append('file', new Blob([buf], { type: 'audio/wav' }), 'practice.wav');

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey },
        body: form,
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) {
        const detail = (await res.text()).slice(0, 200);
        if (attempt === 0 && [429, 500, 502, 503].includes(res.status)) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        return { ok: false, error: `Speech transcription failed (${res.status}): ${detail}` };
      }
      const data = await res.json();
      return { ok: true, text: String(data.text || '').trim() };
    } catch (e) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return { ok: false, error: 'Could not reach speech service: ' + ((e && e.message) || e) };
    }
  }
  return { ok: false, error: 'Speech transcription failed.' };
}

module.exports = {
  SCENARIOS,
  DIFFICULTIES,
  ACCENTS,
  practiceBuildLesson,
  practiceTurn,
  practiceReport,
  transcribePracticeWav,
};
