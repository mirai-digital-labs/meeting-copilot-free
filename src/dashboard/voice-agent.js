'use strict';
/* Free AI Voice Calling Agent (renderer). */

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.copilot;

  let vaActive = false;
  let speaking = false;
  let currentAudio = null;
  let currentUrl = null;

  const GEMINI_VOICES = [
    { id: 'Puck', label: 'Puck (Male, Friendly & Natural)' },
    { id: 'Charon', label: 'Charon (Male, Deep & Calm)' },
    { id: 'Fenrir', label: 'Fenrir (Male, Energetic)' },
    { id: 'Kore', label: 'Kore (Female, Clear & Pro)' },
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

  function populateVoices() {
    const eng = $('vaTtsEngine').value;
    const sel = $('vaVoice');
    sel.innerHTML = '';

    if (eng === 'browser') {
      const all = (window.speechSynthesis && window.speechSynthesis.getVoices()) || [];
      const en = all.filter((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
      const pool = en.length ? en : all;
      for (const v of pool) {
        const o = document.createElement('option');
        o.value = v.name;
        o.textContent = `${v.name} (${v.lang})`;
        sel.appendChild(o);
      }
      return;
    }

    const list = eng === 'groq' ? GROQ_VOICES : GEMINI_VOICES;
    for (const v of list) {
      const o = document.createElement('option');
      o.value = v.id;
      o.textContent = v.label;
      sel.appendChild(o);
    }
  }

  $('vaTtsEngine').onchange = populateVoices;
  populateVoices();
  if (window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => {
      if ($('vaTtsEngine').value === 'browser') populateVoices();
    };
  }

  async function refreshOutputs() {
    const sel = $('vaSink');
    if (!sel || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const outs = devs.filter((d) => d.kind === 'audiooutput');
      const prev = sel.value;
      sel.innerHTML = '';

      let cableId = '';
      for (const d of outs) {
        const o = document.createElement('option');
        o.value = d.deviceId;
        const name = d.label || (d.deviceId === 'default' ? 'System Default Speaker' : d.deviceId);
        o.textContent = name;
        if (/cable input|vb-audio/i.test(name)) cableId = d.deviceId;
        sel.appendChild(o);
      }
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
      else if (cableId) sel.value = cableId;

      if ($('vaBargeIn')) {
        const curLabel = ($('vaSink').selectedOptions?.[0]?.textContent || '');
        $('vaBargeIn').checked = /cable input|vb-audio/i.test(curLabel);
      }
      $('vaCableNotice').textContent = cableId
        ? '✅ VB-Cable detected! AI ki awaaz seedha "CABLE Input" par jayegi (Zoom/Meet/WhatsApp mein Mic = CABLE Output rakhein).'
        : '💡 Abhi Speaker par test kar sakte hain. Zoom/Google Meet/WhatsApp call ke andar AI ko bolwane ke liye free "VB-Cable" install karke yahan CABLE Input chunein.';
    } catch {
      /* ignore enumeration errors */
    }
  }

  refreshOutputs();
  $('vaRefreshOut').onclick = refreshOutputs;
  $('vaSink').onchange = () => {
    const lbl = $('vaSink').selectedOptions?.[0]?.textContent || '';
    if ($('vaBargeIn')) $('vaBargeIn').checked = /cable input|vb-audio/i.test(lbl);
  };

  function showErr(msg) {
    const el = $('vaErr');
    if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function setStatus(txt) {
    $('vaStatus').textContent = txt;
  }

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

  function getConfig() {
    return {
      agentName: $('vaName').value.trim() || 'Alex',
      agentRole: $('vaRole').value.trim() || 'Representative',
      rules: $('vaRules').value.trim(),
      autoSpeak: $('vaAutoSpeak').checked,
      bargeIn: !!($('vaBargeIn') && $('vaBargeIn').checked),
      ttsEngine: $('vaTtsEngine').value,
      voice: $('vaVoice').value,
      brief: $('vaUseBrief').checked ? readBriefFromDom() : null,
    };
  }

  function stopPlayback(notifyMain = true) {
    if (currentAudio) {
      try { currentAudio.pause(); currentAudio.src = ''; } catch { /* ignore */ }
      currentAudio = null;
    }
    if (currentUrl) {
      try { URL.revokeObjectURL(currentUrl); } catch { /* ignore */ }
      currentUrl = null;
    }
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch { /* ignore */ }
    if (speaking && notifyMain) {
      speaking = false;
      api.vaSpokeDone();
    } else {
      speaking = false;
    }
    $('vaStopSpeakBtn').disabled = true;
  }

  async function playPayload(payload) {
    stopPlayback(false);
    speaking = true;
    $('vaStopSpeakBtn').disabled = false;
    setStatus('🔊 AI Agent speaking...');

    const done = () => {
      speaking = false;
      $('vaStopSpeakBtn').disabled = true;
      if (currentUrl) {
        try { URL.revokeObjectURL(currentUrl); } catch { /* ignore */ }
        currentUrl = null;
      }
      currentAudio = null;
      api.vaSpokeDone();
      if (vaActive) setStatus('🎧 Listening to caller...');
    };

    if (payload.b64 && !payload.fallbackBrowser) {
      try {
        const bin = atob(payload.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: payload.mime || 'audio/wav' });
        currentUrl = URL.createObjectURL(blob);
        const audio = new Audio(currentUrl);
        currentAudio = audio;

        const sinkId = $('vaSink')?.value;
        if (sinkId && sinkId !== 'default' && typeof audio.setSinkId === 'function') {
          try { await audio.setSinkId(sinkId); } catch { /* fallback to default output */ }
        }
        audio.onended = done;
        audio.onerror = done;
        await audio.play();
        return;
      } catch {
        /* fallback to browser speech */
      }
    }

    // Browser speech fallback
    if (window.speechSynthesis && payload.text) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(payload.text);
        const voices = window.speechSynthesis.getVoices() || [];
        const match = voices.find((v) => v.name === $('vaVoice')?.value)
          || voices.find((v) => /natural|online/i.test(v.name) && /en/i.test(v.lang))
          || voices.find((v) => /en-us/i.test(v.lang));
        if (match) u.voice = match;
        u.lang = match?.lang || 'en-US';
        u.rate = 0.96;
        u.onend = done;
        u.onerror = done;
        window.speechSynthesis.speak(u);
        return;
      } catch { /* fall through */ }
    }
    done();
  }

  function appendMsg(role, text, isDraft = false) {
    const feed = $('vaFeed');
    const div = document.createElement('div');
    div.className = 'p-msg ' + (role === 'them' ? 'client' : 'user');

    const head = document.createElement('div');
    head.className = 'p-msg-head';
    const tag = document.createElement('span');
    tag.className = 'p-tag ' + (role === 'them' ? 'them' : 'me');
    tag.textContent = role === 'them' ? 'CALLER' : (isDraft ? 'AI DRAFT (CLICK SPEAK)' : 'AI AGENT SPOKE');
    head.appendChild(tag);

    if (role !== 'them') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'p-mini';
      btn.textContent = isDraft ? '🔊 Speak This' : '🔊 Replay';
      btn.onclick = () => api.vaSay(text, getConfig());
      head.appendChild(btn);
    }

    const body = document.createElement('div');
    body.className = 'p-msg-body';
    body.textContent = text;
    div.append(head, body);
    feed.appendChild(div);
    feed.scrollTop = feed.scrollHeight;
  }

  function updateButtons() {
    $('vaStartBtn').classList.toggle('hidden', vaActive);
    $('vaStopBtn').classList.toggle('hidden', !vaActive);
    $('vaGreetBtn').disabled = !vaActive;
    $('vaSendBtn').disabled = !vaActive;
  }

  $('vaStartBtn').onclick = async () => {
    showErr('');
    $('vaFeed').innerHTML = '';
    setStatus('Starting Voice Agent...');
    const r = await api.vaStart(getConfig());
    if (!r || !r.ok) {
      setStatus('Stopped');
      showErr(r?.error || 'Could not start Voice Agent.');
      return;
    }
    vaActive = true;
    updateButtons();
    setStatus('🎧 Listening to caller...');
  };

  $('vaStopBtn').onclick = async () => {
    stopPlayback(false);
    await api.vaStop();
    vaActive = false;
    updateButtons();
    setStatus('Stopped');
  };

  $('vaStopSpeakBtn').onclick = () => stopPlayback(true);

  $('vaGreetBtn').onclick = async () => {
    const cfg = getConfig();
    const line = `Hello! This is ${cfg.agentName}. Thanks for taking my call, how are you doing today?`;
    await api.vaSay(line, cfg);
  };

  $('vaSendBtn').onclick = async () => {
    const t = $('vaCustomText').value.trim();
    if (!t || !vaActive) return;
    $('vaCustomText').value = '';
    await api.vaSay(t, getConfig());
  };

  $('vaCustomText').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('vaSendBtn').click();
    }
  });

  // Live IPC events from main.js
  api.on('va:event', (ev) => {
    if (!ev) return;
    if (ev.type === 'turn') appendMsg('them', ev.text);
    else if (ev.type === 'draft') appendMsg('agent', ev.text, true);
    else if (ev.type === 'speak') {
      appendMsg('agent', ev.text, false);
      playPayload(ev);
    } else if (ev.type === 'interrupt') {
      stopPlayback(false);
      if (vaActive) setStatus('🎧 Caller interrupted — listening...');
    } else if (ev.type === 'error') {
      showErr(ev.message || 'Voice Agent error');
    } else if (ev.type === 'level') {
      $('vaMeter').value = Math.min(100, Math.round((ev.them || 0) * 400));
    } else if (ev.type === 'stopped') {
      stopPlayback(false);
      vaActive = false;
      updateButtons();
      setStatus('Stopped');
    }
  });

  updateButtons();
})();
