'use strict';
/* Guided Beginner Bootcamp + AI Client Practice Mode (renderer). */

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.copilot;

  // Step state: 'setup' | 'words' | 'sentences' | 'call'
  let step = 'setup';
  let lesson = null;      // { detectedField, welcomeRoman, updatedBriefContext, words, sentences }
  let wordIdx = 0;
  let sentIdx = 0;
  let usedWords = [];

  // Call state
  let active = false;
  let busy = false;
  let history = [];       // [{ role: 'client'|'user', text }]
  let latestHint = null;

  // Shared mic recorder state (used for Word drill, Sentence drill, AND Call!)
  let recording = false;
  let recMode = null;     // 'word' | 'sentence' | 'call'
  let mediaStream = null;
  let audioCtx = null;
  let processor = null;
  let sourceNode = null;
  let chunks = [];
  let inputSampleRate = 48000;

  // ---------------- TTS ----------------

  function loadVoices() {
    const sel = $('pVoice');
    if (!sel || !window.speechSynthesis) return;
    const all = window.speechSynthesis.getVoices() || [];
    const en = all.filter((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
    const pool = en.length ? en : all;
    const prev = sel.value;
    sel.innerHTML = '';

    const sorted = [...pool].sort((a, b) => {
      const score = (v) => (/natural|online/i.test(v.name) ? 4 : 0)
        + (/en-us/i.test(v.lang) ? 2 : 0)
        + (/aria|guy|jenny|andrew|emma|ava|brian|david|zira/i.test(v.name) ? 1 : 0);
      return score(b) - score(a);
    });

    for (const v of sorted) {
      const opt = document.createElement('option');
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(opt);
    }
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  if (window.speechSynthesis) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function speakText(text, rateOverride) {
    if (!text || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const chosen = $('pVoice')?.value;
      const voices = window.speechSynthesis.getVoices() || [];
      const match = voices.find((v) => v.name === chosen);
      if (match) u.voice = match;
      u.lang = match?.lang || 'en-US';
      u.rate = rateOverride || parseFloat($('pSpeed')?.value || '0.9') || 0.9;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  function stopSpeaking() {
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }

  // ---------------- Helpers ----------------

  function readBriefFromDom() {
    return {
      title: $('title')?.value.trim() || '',
      kind: $('kind')?.value || 'client call',
      company: $('company')?.value.trim() || '',
      role: $('role')?.value.trim() || '',
      otherSide: $('otherSide')?.value.trim() || '',
      goal: $('goal')?.value.trim() || '',
      background: $('background')?.value.trim() || '',
      terms: ($('terms')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
    };
  }

  function getOpts() {
    const coachParts = [
      $('pCoachField')?.value.trim() ? `Field/Work: ${$('pCoachField').value.trim()}` : '',
      $('pCoachOffer')?.value.trim() ? `Offer/Rates: ${$('pCoachOffer').value.trim()}` : '',
      lesson?.updatedBriefContext ? `Lesson Summary: ${lesson.updatedBriefContext}` : '',
    ].filter(Boolean).join('\n');

    return {
      scenario: $('pScenario').value,
      customContext: $('pCustom').value.trim(),
      coachContext: coachParts,
      userField: $('pCoachField')?.value.trim() || '',
      userOffer: $('pCoachOffer')?.value.trim() || '',
      day: parseInt($('pDay')?.value || '1', 10) || 1,
      excludeWords: usedWords,
      level: $('pLevel')?.value || 'beginner',
      difficulty: $('pDifficulty').value,
      clientAccent: $('pAccent').value,
    };
  }

  function showPracticeErr(msg) {
    const el = $('pErr');
    if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function setStatus(msg) { $('pStatus').textContent = msg; }

  function makeListenBtn(text, label = 'Listen', rate) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'p-mini';
    b.textContent = `🔊 ${label}`;
    b.onclick = () => speakText(text, rate);
    return b;
  }

  // ---------------- Step Switching ----------------

  function setStep(next) {
    step = next;
    $('pStepSetup').classList.toggle('hidden', step !== 'setup');
    $('pStepWords').classList.toggle('hidden', step !== 'words');
    $('pStepSentences').classList.toggle('hidden', step !== 'sentences');
    $('pStepCall').classList.toggle('hidden', step !== 'call');

    for (const b of document.querySelectorAll('.p-stepper button')) {
      b.classList.toggle('on', b.dataset.step === step);
    }

    if (step === 'setup') refreshBriefNotice();
    if (step === 'words') renderWordCard();
    if (step === 'sentences') renderSentenceCard();
    updateControls();
  }

  for (const b of document.querySelectorAll('.p-stepper button')) {
    b.onclick = () => {
      if (recording) cancelRecording();
      stopSpeaking();
      const target = b.dataset.step;
      if ((target === 'words' || target === 'sentences') && !lesson) {
        showPracticeErr('Pehle Step 1 mein "Build My Practice Lesson" dabayein (ya seedha Step 3 AI Client Call par jayein).');
        return;
      }
      showPracticeErr('');
      setStep(target);
    };
  }

  function refreshBriefNotice() {
    const b = readBriefFromDom();
    const hasBrief = (b.background && b.background.length > 15) || b.role || b.company;
    $('pBriefNotice').textContent = hasBrief
      ? `✅ Aapka Main Brief ("${b.title || b.role || 'Current Brief'}") mil gaya hai. Aap neeche details add bhi kar sakte hain ya seedha Lesson bana lein.`
      : '💡 Aapka Main Brief abhi khali hai — koi baat nahi! Neeche 2 asaan boxes mein Roman Urdu ya English mein batayein aap kya kaam karte hain, aur AI Coach aapka lesson tayyar kar dega.';
  }

  // Refresh notice whenever user clicks Practice tab
  const practiceTabBtn = document.querySelector('#tabs button[data-tab="practice"]');
  if (practiceTabBtn) {
    practiceTabBtn.addEventListener('click', () => {
      if (step === 'setup') refreshBriefNotice();
    });
  }

  $('pScenario').onchange = () => {
    $('pCustomWrap').classList.toggle('hidden', $('pScenario').value !== 'custom');
  };

  function updateControls() {
    $('pStartBtn').classList.toggle('hidden', active);
    $('pFinishBtn').classList.toggle('hidden', !active);
    $('pResetBtn').classList.toggle('hidden', !active);
    $('pStage').classList.toggle('hidden', !active && !history.length);
    $('pSpeakBtn').disabled = !active || busy;
    $('pSendBtn').disabled = !active || busy || recording;
    $('pHintBtn').disabled = !active || !latestHint;
    $('pFinishBtn').disabled = busy || !history.some((h) => h.role === 'user');
  }

  // ---------------- Step 1: Build Lesson ----------------

  async function loadLessonBatch(advanceDay = false) {
    if (busy) return;
    showPracticeErr('');
    if (advanceDay && $('pDay')) {
      const cur = parseInt($('pDay').value || '1', 10) || 1;
      const next = Math.min(5, cur + 1);
      $('pDay').value = String(next);
    }
    const opts = getOpts();
    const b = readBriefFromDom();
    const hasAny = opts.userField || opts.userOffer || opts.customContext
      || (b.background && b.background.length > 10) || opts.scenario !== 'brief';

    if (!hasAny) {
      showPracticeErr('Pehle batayein ke aap kis field/kaam ki practice karna chahte hain (maslan "Truck dispatching" ya upar Scenario select karein).');
      return;
    }

    busy = true;
    $('pBuildLessonBtn').disabled = true;
    $('pNextBatchWords').disabled = true;
    $('pNextBatchSent').disabled = true;
    $('pBuildLessonBtn').textContent = 'AI Coach tayyar kar raha hai...';
    $('pNextBatchWords').textContent = 'Loading next batch...';
    $('pNextBatchSent').textContent = 'Loading next batch...';

    const r = await api.practiceLesson(opts, b);
    busy = false;
    $('pBuildLessonBtn').disabled = false;
    $('pNextBatchWords').disabled = false;
    $('pNextBatchSent').disabled = false;
    $('pBuildLessonBtn').textContent = '🎯 Build My Words & Sentences Lesson';
    $('pNextBatchWords').textContent = '+ Next Lesson Batch';
    $('pNextBatchSent').textContent = '+ Next Lesson Batch';

    if (!r || !r.ok) {
      showPracticeErr(r?.error || 'Could not build lesson.');
      return;
    }

    lesson = r.lesson;
    for (const w of lesson.words || []) {
      if (w && w.word && !usedWords.includes(w.word)) usedWords.push(w.word);
    }
    wordIdx = 0;
    sentIdx = 0;
    const tag = lesson.dayTitle || `Day ${opts.day}`;
    $('pWarmupWelcome').textContent = `${tag} — ${lesson.welcomeRoman || lesson.detectedField}`;
    $('pSentWelcome').textContent = `${tag} — ab in chhote jumlon ko bolne ki practice karein:`;
    setStep('words');
  }

  $('pBuildLessonBtn').onclick = () => loadLessonBatch(false);
  $('pNextBatchWords').onclick = () => { if (recording) cancelRecording(); stopSpeaking(); loadLessonBatch(true); };
  $('pNextBatchSent').onclick = () => { if (recording) cancelRecording(); stopSpeaking(); loadLessonBatch(true); };

  $('pSkipToCallBtn').onclick = () => {
    showPracticeErr('');
    setStep('call');
  };

  // ---------------- Step 2A: Word-by-Word Drill ----------------

  function normWords(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
  }

  function renderWordCard() {
    if (!lesson || !lesson.words.length) return;
    const total = lesson.words.length;
    wordIdx = Math.max(0, Math.min(total - 1, wordIdx));
    const w = lesson.words[wordIdx];

    $('pWordCount').textContent = `Word ${wordIdx + 1} of ${total}`;
    $('pWordProg').max = total;
    $('pWordProg').value = wordIdx + 1;
    $('pWordText').textContent = w.word;
    $('pWordPhonetic').textContent = w.phonetic ? `[ ${w.phonetic} ]` : '';
    $('pWordMeaning').textContent = `Matlab: ${w.meaningRoman || ''}`;
    $('pWordTip').textContent = w.tipRoman ? `Tip: ${w.tipRoman}` : '';
    $('pWordFeedback').classList.add('hidden');
    $('pWordFeedback').innerHTML = '';

    $('pWordPrev').disabled = wordIdx === 0 || recording;
    $('pWordNext').disabled = wordIdx >= total - 1 || recording;
  }

  $('pWordSlow').onclick = () => {
    const w = lesson?.words?.[wordIdx];
    if (w) speakText(w.word, 0.7);
  };
  $('pWordNorm').onclick = () => {
    const w = lesson?.words?.[wordIdx];
    if (w) speakText(w.word, 0.95);
  };
  $('pWordPrev').onclick = () => { wordIdx--; renderWordCard(); };
  $('pWordNext').onclick = () => { wordIdx++; renderWordCard(); };
  $('pToSentBtn').onclick = () => {
    if (recording) cancelRecording();
    stopSpeaking();
    setStep('sentences');
  };

  function evaluateWordAttempt(heard) {
    const w = lesson?.words?.[wordIdx];
    if (!w) return;
    const targetTokens = normWords(w.word);
    const heardTokens = normWords(heard);
    const matched = targetTokens.every((t) =>
      heardTokens.some((h) => h === t || (t.length >= 4 && h.startsWith(t.slice(0, 4)))),
    );

    const fb = $('pWordFeedback');
    fb.classList.remove('hidden', 'good', 'warn');
    fb.classList.add(matched ? 'good' : 'warn');
    fb.innerHTML = matched
      ? `✅ <b>Shabash!</b> Aap ne "<b>${w.word}</b>" bilkul sahi bola! <i>(Whisper heard: "${heard}")</i>`
      : `⚠️ Aap ki awaaz "<b>${heard || '(kuch sunai nahi diya)'}</b>" sunai di — pehle <b>🔊 Suno (Slow)</b> dabayein aur phir aaram se <b>${w.phonetic || w.word}</b> bol kar try karein!`;
  }

  // ---------------- Step 2B: Sentence Drill ----------------

  function renderSentenceCard() {
    if (!lesson || !lesson.sentences.length) return;
    const total = lesson.sentences.length;
    sentIdx = Math.max(0, Math.min(total - 1, sentIdx));
    const s = lesson.sentences[sentIdx];

    $('pSentCount').textContent = `Sentence ${sentIdx + 1} of ${total}`;
    $('pSentProg').max = total;
    $('pSentProg').value = sentIdx + 1;
    $('pSentText').textContent = s.english;
    $('pSentPhonetic').textContent = s.phonetic ? `Bolne ka tareeqa: ${s.phonetic}` : '';
    $('pSentMeaning').textContent = `Matlab: ${s.meaningRoman || ''}`;
    $('pSentFeedback').classList.add('hidden');
    $('pSentFeedback').innerHTML = '';

    $('pSentPrev').disabled = sentIdx === 0 || recording;
    $('pSentNext').disabled = sentIdx >= total - 1 || recording;
  }

  $('pSentSlow').onclick = () => {
    const s = lesson?.sentences?.[sentIdx];
    if (s) speakText(s.english, 0.75);
  };
  $('pSentNorm').onclick = () => {
    const s = lesson?.sentences?.[sentIdx];
    if (s) speakText(s.english, 0.95);
  };
  $('pSentPrev').onclick = () => { sentIdx--; renderSentenceCard(); };
  $('pSentNext').onclick = () => { sentIdx++; renderSentenceCard(); };
  $('pBackWordsBtn').onclick = () => {
    if (recording) cancelRecording();
    stopSpeaking();
    setStep('words');
  };
  $('pToCallBtn').onclick = () => {
    if (recording) cancelRecording();
    stopSpeaking();
    setStep('call');
  };

  function evaluateSentenceAttempt(heard) {
    const s = lesson?.sentences?.[sentIdx];
    if (!s) return;
    const targetWords = s.english.split(/\s+/).filter(Boolean);
    const heardSet = new Set(normWords(heard));

    let hits = 0;
    const fb = $('pSentFeedback');
    fb.innerHTML = '';
    const diff = document.createElement('div');
    diff.className = 'p-diff-row';

    for (const rawW of targetWords) {
      const clean = normWords(rawW)[0] || '';
      const ok = !clean || heardSet.has(clean)
        || (clean.length >= 5 && [...heardSet].some((h) => h.startsWith(clean.slice(0, 4))));
      if (ok) hits++;
      const span = document.createElement('span');
      span.className = ok ? 'p-w-ok' : 'p-w-miss';
      span.textContent = rawW;
      diff.appendChild(span);
    }

    const ratio = targetWords.length ? Math.round((hits / targetWords.length) * 100) : 0;
    fb.classList.remove('hidden', 'good', 'warn');
    fb.classList.add(ratio >= 75 ? 'good' : 'warn');

    const msg = document.createElement('div');
    msg.innerHTML = ratio >= 75
      ? `✅ <b>Bohat Achha (${ratio}% match)!</b> Aap ne yeh sentence saaf bola.`
      : `⚠️ <b>${ratio}% match</b> — Red alfaaz par thora zor dein. Pehle <b>🔊 Suno (Slow)</b> sun kar dobara bolein.`;
    const heardLine = document.createElement('small');
    heardLine.textContent = `Aap ki awaaz suni gayi: "${heard}"`;
    fb.append(msg, diff, heardLine);
  }

  // ---------------- Step 3: Live AI Client Call ----------------

  function appendClientTurn(reply, romanHint) {
    const feed = $('pFeed');
    const card = document.createElement('div');
    card.className = 'p-msg client';

    const head = document.createElement('div');
    head.className = 'p-msg-head';
    const tag = document.createElement('span');
    tag.className = 'p-tag them';
    tag.textContent = 'AI CLIENT';
    const actions = document.createElement('div');
    actions.className = 'p-msg-actions';
    actions.appendChild(makeListenBtn(reply, 'Replay'));

    const body = document.createElement('div');
    body.className = 'p-msg-body';

    if ($('pHideText').checked) {
      body.textContent = '🎧 Listening mode — click "Show text" to read what the client said.';
      body.classList.add('muted');
      const rev = document.createElement('button');
      rev.type = 'button';
      rev.className = 'p-mini';
      rev.textContent = 'Show text';
      rev.onclick = () => {
        body.textContent = reply;
        body.classList.remove('muted');
        rev.remove();
      };
      actions.appendChild(rev);
    } else {
      body.textContent = reply;
    }

    let romanEl = null;
    if (romanHint) {
      romanEl = document.createElement('div');
      romanEl.className = 'p-roman hidden';
      romanEl.textContent = `Matlab: ${romanHint}`;
      const trBtn = document.createElement('button');
      trBtn.type = 'button';
      trBtn.className = 'p-mini';
      trBtn.textContent = 'Roman Urdu';
      trBtn.onclick = () => romanEl.classList.toggle('hidden');
      actions.appendChild(trBtn);
    }

    head.append(tag, actions);
    card.append(head, body);
    if (romanEl) card.appendChild(romanEl);
    feed.appendChild(card);
    feed.scrollTop = feed.scrollHeight;
  }

  function appendUserTurn(userText, coach) {
    const feed = $('pFeed');
    const card = document.createElement('div');
    card.className = 'p-msg user';

    const head = document.createElement('div');
    head.className = 'p-msg-head';
    const tag = document.createElement('span');
    tag.className = 'p-tag me';
    tag.textContent = 'YOU SPOKE';
    head.appendChild(tag);

    const body = document.createElement('div');
    body.className = 'p-msg-body';
    body.textContent = userText;
    card.append(head, body);

    if (coach && $('pInstantCoach').checked) {
      const c = document.createElement('div');
      c.className = 'p-coach';

      const top = document.createElement('div');
      top.className = 'p-coach-top';
      const title = document.createElement('b');
      title.textContent = `Coach Feedback (${coach.clarityScore || 7}/10)`;
      top.appendChild(title);
      c.appendChild(top);

      if (coach.summaryRoman) {
        const sum = document.createElement('div');
        sum.className = 'p-coach-note';
        sum.textContent = coach.summaryRoman;
        c.appendChild(sum);
      }

      if (coach.betterEnglish) {
        const bet = document.createElement('div');
        bet.className = 'p-better';
        const line = document.createElement('div');
        line.className = 'p-better-row';
        const txt = document.createElement('span');
        txt.innerHTML = '<b>Easy &amp; Natural:</b> ';
        txt.appendChild(document.createTextNode(coach.betterEnglish));
        line.append(txt, makeListenBtn(coach.betterEnglish, 'Hear it', 0.85));
        bet.appendChild(line);
        if (coach.betterRoman) {
          const rm = document.createElement('div');
          rm.className = 'p-roman';
          rm.textContent = `Matlab: ${coach.betterRoman}`;
          bet.appendChild(rm);
        }
        c.appendChild(bet);
      }

      if (Array.isArray(coach.pronunciationTips) && coach.pronunciationTips.length) {
        const pw = document.createElement('div');
        pw.className = 'p-pron-list';
        for (const item of coach.pronunciationTips) {
          if (!item || !item.word) continue;
          const chip = document.createElement('div');
          chip.className = 'p-pron-chip';
          const lbl = document.createElement('span');
          lbl.textContent = `${item.word} [${item.phonetic || ''}]`;
          chip.append(lbl, makeListenBtn(item.word, 'Say', 0.78));
          if (item.tipRoman) {
            const tp = document.createElement('small');
            tp.textContent = item.tipRoman;
            chip.appendChild(tp);
          }
          pw.appendChild(chip);
        }
        c.appendChild(pw);
      }

      card.appendChild(c);
    }

    feed.appendChild(card);
    feed.scrollTop = feed.scrollHeight;
  }

  function renderHint(hint) {
    const box = $('pHintBox');
    if (!hint || !hint.easyEnglish) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'p-better-row';
    const txt = document.createElement('span');
    txt.innerHTML = '<b>Say this (Easy-Speak):</b> ';
    txt.appendChild(document.createTextNode(hint.easyEnglish));
    row.append(txt, makeListenBtn(hint.easyEnglish, 'Hear Hint', 0.82));
    box.appendChild(row);

    if (hint.romanMeaning) {
      const rm = document.createElement('div');
      rm.className = 'p-roman';
      rm.textContent = `Matlab: ${hint.romanMeaning}`;
      box.appendChild(rm);
    }

    if (Array.isArray(hint.pronunciation) && hint.pronunciation.length) {
      const pw = document.createElement('div');
      pw.className = 'p-pron-list';
      for (const item of hint.pronunciation) {
        if (!item || !item.word) continue;
        const chip = document.createElement('div');
        chip.className = 'p-pron-chip';
        const lbl = document.createElement('span');
        lbl.textContent = `${item.word} [${item.phonetic || ''}]`;
        chip.append(lbl, makeListenBtn(item.word, 'Say', 0.78));
        pw.appendChild(chip);
      }
      box.appendChild(pw);
    }
  }

  $('pHintBtn').onclick = () => {
    if (!latestHint) return;
    const box = $('pHintBox');
    if (box.classList.contains('hidden')) {
      renderHint(latestHint);
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  };

  $('pStartBtn').onclick = async () => {
    showPracticeErr('');
    stopSpeaking();
    history = [];
    latestHint = null;
    $('pFeed').innerHTML = '';
    $('pHintBox').classList.add('hidden');
    $('pReport').classList.add('hidden');
    $('pReport').innerHTML = '';

    active = true;
    busy = true;
    setStatus('Dialing AI client...');
    updateControls();

    const r = await api.practiceTurn({ ...getOpts(), history: [], userText: null }, readBriefFromDom());
    busy = false;
    if (!r || !r.ok) {
      active = false;
      setStatus('Could not start');
      showPracticeErr(r?.error || 'Could not reach the AI.');
      updateControls();
      return;
    }

    const t = r.turn;
    history.push({ role: 'client', text: t.clientReply });
    latestHint = t.nextHint || null;
    appendClientTurn(t.clientReply, t.clientRomanHint);
    if ($('pAutoSpeak').checked) speakText(t.clientReply);
    setStatus('Your turn — speak or type your reply');
    updateControls();
  };

  async function submitUserReply(userText) {
    const text = (userText || '').trim();
    if (!text || !active || busy) return;
    showPracticeErr('');
    stopSpeaking();
    $('pHintBox').classList.add('hidden');

    busy = true;
    setStatus('Coach is checking & client is replying...');
    updateControls();

    const r = await api.practiceTurn({ ...getOpts(), history, userText: text }, readBriefFromDom());
    busy = false;
    if (!r || !r.ok) {
      showPracticeErr(r?.error || 'AI error while replying.');
      setStatus('Try speaking or sending again');
      updateControls();
      return;
    }

    const t = r.turn;
    appendUserTurn(text, t.coach);
    history.push({ role: 'user', text });
    history.push({ role: 'client', text: t.clientReply });
    latestHint = t.nextHint || null;
    $('pText').value = '';

    appendClientTurn(t.clientReply, t.clientRomanHint);
    if ($('pAutoSpeak').checked) speakText(t.clientReply);
    setStatus('Your turn — speak or type your reply');
    updateControls();
  }

  $('pSendBtn').onclick = () => submitUserReply($('pText').value);
  $('pText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitUserReply($('pText').value);
    }
  });

  $('pResetBtn').onclick = () => {
    stopSpeaking();
    if (recording) cancelRecording();
    active = false;
    busy = false;
    history = [];
    latestHint = null;
    $('pFeed').innerHTML = '';
    $('pHintBox').classList.add('hidden');
    $('pReport').classList.add('hidden');
    setStatus('Ready to practice');
    showPracticeErr('');
    updateControls();
  };

  $('pFinishBtn').onclick = async () => {
    if (busy) return;
    stopSpeaking();
    if (recording) cancelRecording();
    showPracticeErr('');
    busy = true;
    setStatus('Generating your pronunciation & call scorecard...');
    updateControls();

    const r = await api.practiceReport({ ...getOpts(), history }, readBriefFromDom());
    busy = false;
    active = false;
    updateControls();

    if (!r || !r.ok) {
      showPracticeErr(r?.error || 'Could not generate report.');
      setStatus('Report failed');
      return;
    }
    renderReport(r.report);
    setStatus('Practice finished — review your scorecard below');
  };

  function renderReport(rep) {
    const box = $('pReport');
    box.innerHTML = '';
    box.classList.remove('hidden');

    const head = document.createElement('div');
    head.className = 'p-rep-head';
    head.innerHTML = `<h3>Practice Call Scorecard</h3><span class="pill live">Overall: ${rep.overallScore || 7}/10</span>`;
    box.appendChild(head);

    if (rep.scores) {
      const grid = document.createElement('div');
      grid.className = 'p-score-grid';
      for (const [k, label] of [
        ['fluency', 'Fluency'],
        ['pronunciation', 'Pronunciation'],
        ['confidence', 'Confidence'],
        ['persuasion', 'Negotiation'],
      ]) {
        const val = Number(rep.scores[k] || 7);
        const item = document.createElement('div');
        item.className = 'p-score-item';
        item.innerHTML = `<div class="p-score-lbl"><span>${label}</span><b>${val}/10</b></div><progress max="10" value="${val}"></progress>`;
        grid.appendChild(item);
      }
      box.appendChild(grid);
    }

    if (Array.isArray(rep.strengthsRoman) && rep.strengthsRoman.length) {
      const sec = document.createElement('div');
      sec.className = 'p-rep-sec';
      sec.innerHTML = '<b>Achhi Baatein (Strengths):</b>';
      const ul = document.createElement('ul');
      for (const s of rep.strengthsRoman) {
        const li = document.createElement('li');
        li.textContent = s;
        ul.appendChild(li);
      }
      sec.appendChild(ul);
      box.appendChild(sec);
    }

    if (Array.isArray(rep.mistakes) && rep.mistakes.length) {
      const sec = document.createElement('div');
      sec.className = 'p-rep-sec';
      sec.innerHTML = '<b>Jahan Behtari Ho Sakti Hai:</b>';
      for (const m of rep.mistakes) {
        const row = document.createElement('div');
        row.className = 'p-mistake';
        const d1 = document.createElement('div');
        d1.textContent = `You said: "${m.youSaid || ''}"`;
        const d2 = document.createElement('div');
        d2.className = 'p-better-row';
        const sp = document.createElement('span');
        sp.innerHTML = '<b>Better:</b> ';
        sp.appendChild(document.createTextNode(m.betterEnglish || ''));
        d2.append(sp, makeListenBtn(m.betterEnglish || '', 'Hear', 0.85));
        row.append(d1, d2);
        if (m.romanWhy) {
          const d3 = document.createElement('div');
          d3.className = 'p-roman';
          d3.textContent = m.romanWhy;
          row.appendChild(d3);
        }
        sec.appendChild(row);
      }
      box.appendChild(sec);
    }

    if (Array.isArray(rep.wordsToPractice) && rep.wordsToPractice.length) {
      const sec = document.createElement('div');
      sec.className = 'p-rep-sec';
      sec.innerHTML = '<b>Pronunciation Practice Words:</b>';
      const pw = document.createElement('div');
      pw.className = 'p-pron-list';
      for (const w of rep.wordsToPractice) {
        const chip = document.createElement('div');
        chip.className = 'p-pron-chip';
        const lbl = document.createElement('span');
        lbl.textContent = `${w.word} [${w.phonetic || ''}]`;
        chip.append(lbl, makeListenBtn(w.word, 'Say', 0.78));
        if (w.tipRoman) {
          const tp = document.createElement('small');
          tp.textContent = w.tipRoman;
          chip.appendChild(tp);
        }
        pw.appendChild(chip);
      }
      sec.appendChild(pw);
      box.appendChild(sec);
    }

    if (rep.nextGoalRoman) {
      const g = document.createElement('div');
      g.className = 'p-rep-goal';
      g.innerHTML = '<b>Agli Practice ka Target:</b> ';
      g.appendChild(document.createTextNode(rep.nextGoalRoman));
      box.appendChild(g);
    }

    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------------- Shared Mic Recorder (Words, Sentences, Call) ----------------

  function encodeWav16k(floatChunks, srIn) {
    let total = 0;
    for (const c of floatChunks) total += c.length;
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of floatChunks) { merged.set(c, off); off += c.length; }

    const srOut = 16000;
    let samples;
    if (srIn === srOut) {
      samples = merged;
    } else {
      const ratio = srIn / srOut;
      const outLen = Math.max(1, Math.floor(merged.length / ratio));
      samples = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const i0 = Math.floor(pos);
        const i1 = Math.min(merged.length - 1, i0 + 1);
        const frac = pos - i0;
        samples[i] = merged[i0] * (1 - frac) + merged[i1] * frac;
      }
    }

    const dataBytes = samples.length * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF');
    v.setUint32(4, 36 + dataBytes, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, srOut, true);
    v.setUint32(28, srOut * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, dataBytes, true);

    let p = 44;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      p += 2;
    }
    return new Uint8Array(buf);
  }

  function cleanupRecorder() {
    try { if (processor) processor.disconnect(); } catch { /* ignore */ }
    try { if (sourceNode) sourceNode.disconnect(); } catch { /* ignore */ }
    try { if (audioCtx) audioCtx.close(); } catch { /* ignore */ }
    try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    processor = null;
    sourceNode = null;
    audioCtx = null;
    mediaStream = null;
    for (const id of ['pMeter', 'pWordMeter', 'pSentMeter']) {
      if ($(id)) $(id).value = 0;
    }
  }

  function btnForMode(mode) {
    if (mode === 'word') return { btn: $('pWordSpeak'), meter: $('pWordMeter'), idle: '🎤 Bol Kar Check Karein' };
    if (mode === 'sentence') return { btn: $('pSentSpeak'), meter: $('pSentMeter'), idle: '🎤 Bol Kar Practice Karein' };
    return { btn: $('pSpeakBtn'), meter: $('pMeter'), idle: '🎤 Start Speaking' };
  }

  function cancelRecording() {
    if (recMode) {
      const { btn, idle } = btnForMode(recMode);
      btn.classList.remove('recording');
      btn.textContent = idle;
    }
    recording = false;
    recMode = null;
    chunks = [];
    cleanupRecorder();
  }

  async function handleSpeakToggle(mode) {
    if (busy) return;
    if (mode === 'call' && !active) return;
    showPracticeErr('');

    const { btn, meter, idle } = btnForMode(mode);

    if (!recording) {
      stopSpeaking();
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (e) {
        showPracticeErr(
          'Mic access unavailable (' + ((e && e.message) || e) + '). '
          + 'Windows Sound mein mic check karein, ya Call mode mein neeche type karke Send dabayein.',
        );
        return;
      }

      chunks = [];
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioCtor();
      inputSampleRate = audioCtx.sampleRate || 48000;
      sourceNode = audioCtx.createMediaStreamSource(mediaStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (ev) => {
        if (!recording) return;
        ev.outputBuffer.getChannelData(0).fill(0);
        const data = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(data));
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        const rms = Math.sqrt(sum / data.length);
        meter.value = Math.min(100, Math.round(rms * 400));
      };
      sourceNode.connect(processor);
      processor.connect(audioCtx.destination);

      recording = true;
      recMode = mode;
      btn.classList.add('recording');
      btn.textContent = '⏹ Stop & Check';
      if (mode === 'call') {
        setStatus('Listening to you... speak in English, then click Stop & Check');
        updateControls();
      }
      return;
    }

    // Stop & transcribe
    recording = false;
    const finishedMode = recMode;
    recMode = null;
    const recorded = chunks;
    chunks = [];
    const sr = inputSampleRate;
    cleanupRecorder();
    btn.classList.remove('recording');
    btn.textContent = idle;

    if (!recorded.length) {
      if (finishedMode === 'call') { setStatus('Nothing recorded — try speaking again'); updateControls(); }
      return;
    }

    busy = true;
    btn.disabled = true;
    if (finishedMode === 'call') {
      setStatus('Transcribing your speech...');
      updateControls();
    } else {
      btn.textContent = 'Checking...';
    }

    const wav = encodeWav16k(recorded, sr);
    const hintTerms = [...readBriefFromDom().terms];
    if (finishedMode === 'word' && lesson?.words?.[wordIdx]) hintTerms.unshift(lesson.words[wordIdx].word);
    if (finishedMode === 'sentence' && lesson?.sentences?.[sentIdx]) {
      hintTerms.unshift(lesson.sentences[sentIdx].focusWord || '');
    }

    const tr = await api.practiceTranscribe(wav, hintTerms.filter(Boolean));
    busy = false;
    btn.disabled = false;
    btn.textContent = idle;

    if (!tr || !tr.ok || !tr.text) {
      if (finishedMode === 'word') evaluateWordAttempt('');
      else if (finishedMode === 'sentence') evaluateSentenceAttempt('');
      else {
        showPracticeErr(tr?.error || 'Could not hear any speech. Try speaking louder or type below.');
        setStatus('Your turn — speak or type your reply');
        updateControls();
      }
      return;
    }

    if (finishedMode === 'word') evaluateWordAttempt(tr.text);
    else if (finishedMode === 'sentence') evaluateSentenceAttempt(tr.text);
    else await submitUserReply(tr.text);
  }

  $('pWordSpeak').onclick = () => handleSpeakToggle('word');
  $('pSentSpeak').onclick = () => handleSpeakToggle('sentence');
  $('pSpeakBtn').onclick = () => handleSpeakToggle('call');

  setStep('setup');
})();
