'use strict';
/* Pro Outbound/Inbound AI Phone Agent UI (renderer). */

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.copilot;

  let cfg = null;

  function showErr(msg) {
    const el = $('paErr');
    if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function flash(el) {
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 1600);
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

  function collectConfig() {
    return {
      port: parseInt($('paPort').value, 10) || 8900,
      publicUrl: $('paPublicUrl').value.trim(),
      engine: $('paEngine').value,
      openaiRealtimeKey: $('paRealtimeKey').value.trim(),
      accountSid: $('paSid').value.trim(),
      authToken: $('paToken').value.trim(),
      fromNumber: $('paFrom').value.trim(),
      agentName: $('paAgentName').value.trim() || 'Alex',
      agentRole: $('paAgentRole').value.trim() || 'Representative',
      voice: $('paVoice').value,
      greeting: $('paGreeting').value.trim(),
      rules: $('paRules').value.trim(),
      useBrief: $('paUseBrief').checked,
      delayBetweenCallsSec: parseInt($('paDelay').value, 10) || 8,
    };
  }

  function toggleEngineFields() {
    const isRt = $('paEngine').value === 'openai_realtime';
    $('paRtWrap').classList.toggle('hidden', !isRt);
  }
  $('paEngine').onchange = toggleEngineFields;

  function updateWebhookBox() {
    const base = ($('paPublicUrl').value || '').trim().replace(/\/+$/, '');
    $('paWebhookHint').textContent = base
      ? `Twilio Inbound Webhook URL: ${base}/twiml  (HTTP POST)`
      : 'Twilio Inbound Webhook URL: https://YOUR-URL/twiml  (paste ngrok or Render/Railway URL above)';
  }
  $('paPublicUrl').oninput = updateWebhookBox;

  async function loadConfig() {
    cfg = await api.paGetConfig();
    if (!cfg) return;
    $('paPort').value = cfg.port || 8900;
    $('paPublicUrl').value = cfg.publicUrl || '';
    $('paEngine').value = cfg.engine || 'free';
    $('paRealtimeKey').value = cfg.openaiRealtimeKey || '';
    $('paSid').value = cfg.accountSid || '';
    $('paToken').value = cfg.authToken || '';
    $('paFrom').value = cfg.fromNumber || '';
    $('paAgentName').value = cfg.agentName || 'Alex';
    $('paAgentRole').value = cfg.agentRole || 'Senior Dispatch Representative';
    $('paVoice').value = cfg.voice || 'Puck';
    $('paGreeting').value = cfg.greeting || '';
    $('paRules').value = cfg.rules || '';
    $('paUseBrief').checked = cfg.useBrief !== false;
    $('paDelay').value = cfg.delayBetweenCallsSec || 8;
    toggleEngineFields();
    updateWebhookBox();
  }

  function renderStatus(st) {
    if (!st) return;
    const pill = $('paServerPill');
    pill.textContent = st.running ? `Server ON (:${st.port})` : 'Server OFF';
    pill.classList.toggle('live', !!st.running);
    $('paStartSrvBtn').classList.toggle('hidden', !!st.running);
    $('paStopSrvBtn').classList.toggle('hidden', !st.running);
    $('paActiveCalls').textContent = `Active calls: ${st.activeCalls || 0}`;

    const c = st.campaign || {};
    $('paCampStartBtn').classList.toggle('hidden', !!c.running);
    $('paCampStopBtn').classList.toggle('hidden', !c.running);
    $('paCampStatus').textContent = c.running
      ? `Calling ${c.done}/${c.total}: ${c.current || 'waiting...'}`
      : (c.total ? `Finished ${c.done}/${c.total}` : 'Campaign idle');
  }

  function renderCalls(calls) {
    const wrap = $('paCallLog');
    wrap.innerHTML = '';
    if (!calls || !calls.length) {
      wrap.innerHTML = '<div class="hint">Abhi koi phone call record nahi hai. Test karne ke liye "Simulate Test Call" dabayein.</div>';
      return;
    }
    for (const c of calls.slice(0, 30)) {
      const card = document.createElement('div');
      card.className = 'p-msg ' + (c.interested ? 'user' : 'client');

      const head = document.createElement('div');
      head.className = 'p-msg-head';
      const title = document.createElement('b');
      const who = c.leadName ? `${c.leadName} (${c.remoteNumber})` : (c.remoteNumber || 'Caller');
      title.textContent = `${who} · ${c.direction || 'call'}`;

      const badge = document.createElement('span');
      badge.className = 'pill ' + (c.interested ? 'live' : '');
      badge.textContent = c.dnc ? 'DNC / Opt-out' : (c.interested ? 'Interested Lead' : 'Not Interested');
      head.append(title, badge);

      const sum = document.createElement('div');
      sum.className = 'p-msg-body';
      sum.textContent = c.summary || 'No summary.';
      card.append(head, sum);

      if (c.contactInfo || c.nextAction) {
        const meta = document.createElement('div');
        meta.className = 'p-roman';
        meta.textContent = [c.contactInfo && `Info: ${c.contactInfo}`, c.nextAction && `Next: ${c.nextAction}`]
          .filter(Boolean).join('  |  ');
        card.appendChild(meta);
      }

      if (Array.isArray(c.transcript) && c.transcript.length) {
        const det = document.createElement('details');
        det.className = 'pa-details';
        const sm = document.createElement('summary');
        sm.textContent = `Transcript (${c.transcript.length} turns)`;
        det.appendChild(sm);
        for (const t of c.transcript) {
          const line = document.createElement('div');
          line.className = 'pa-tline';
          line.textContent = `${t.role === 'them' ? 'CALLER' : 'AI'}: ${t.text}`;
          det.appendChild(line);
        }
        card.appendChild(det);
      }

      wrap.appendChild(card);
    }
  }

  async function refreshAll() {
    renderStatus(await api.paStatus());
    renderCalls(await api.paCalls());
  }

  $('paSaveBtn').onclick = async () => {
    showErr('');
    cfg = await api.paSaveConfig(collectConfig());
    flash($('paSavedMsg'));
  };

  $('paCopyWebhookBtn').onclick = () => {
    const base = ($('paPublicUrl').value || '').trim().replace(/\/+$/, '');
    const url = (base || 'https://YOUR-URL') + '/twiml';
    navigator.clipboard?.writeText(url).catch(() => {});
    flash($('paSavedMsg'));
  };

  $('paStartSrvBtn').onclick = async () => {
    showErr('');
    cfg = await api.paSaveConfig(collectConfig());
    const r = await api.paStartServer(cfg.port);
    if (!r || !r.ok) { showErr(r?.error || 'Could not start Phone Server.'); return; }
    renderStatus(await api.paStatus());
  };

  $('paStopSrvBtn').onclick = async () => {
    await api.paStopServer();
    renderStatus(await api.paStatus());
  };

  $('paCallNowBtn').onclick = async () => {
    showErr('');
    cfg = await api.paSaveConfig(collectConfig());
    const r = await api.paCall($('paDialNumber').value.trim(), $('paDialName').value.trim());
    if (!r || !r.ok) { showErr(r?.error || 'Call failed.'); return; }
    $('paLiveFeed').textContent = `Dialing ${r.to} (SID: ${r.callSid})...`;
  };

  $('paCampStartBtn').onclick = async () => {
    showErr('');
    cfg = await api.paSaveConfig(collectConfig());
    const lines = $('paLeadsInput').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const leads = lines.map((line) => {
      const [num, ...rest] = line.split(',');
      return { number: (num || '').trim(), name: rest.join(',').trim() };
    });
    const r = await api.paCampaignStart(leads);
    if (!r || !r.ok) { showErr(r?.error || 'Could not start campaign.'); return; }
    renderStatus(await api.paStatus());
  };

  $('paCampStopBtn').onclick = async () => {
    await api.paCampaignStop();
    renderStatus(await api.paStatus());
  };

  $('paSimBtn').onclick = async () => {
    showErr('');
    cfg = await api.paSaveConfig(collectConfig());
    $('paSimBtn').disabled = true;
    $('paSimBtn').textContent = 'Simulating call...';
    const r = await api.paSimulate({
      remoteNumber: $('paDialNumber').value.trim() || '+15550199',
      leadName: $('paDialName').value.trim() || 'Demo Carrier',
      callerQuestion: $('paSimPrompt').value.trim() || 'How much do you charge and is there a contract?',
      brief: readBriefFromDom(),
    });
    $('paSimBtn').disabled = false;
    $('paSimBtn').textContent = '🧪 Simulate Test Call';
    if (!r || !r.ok) { showErr(r?.error || 'Simulation failed.'); return; }
    await refreshAll();
  };

  $('paClearLogBtn').onclick = async () => {
    renderCalls(await api.paClearCalls());
  };

  api.on('pa:event', (ev) => {
    if (!ev) return;
    if (ev.type === 'status') renderStatus(ev.status);
    else if (ev.type === 'turn') {
      $('paLiveFeed').textContent = `${ev.role === 'them' ? 'CALLER' : 'AI'}: ${ev.text}`;
    } else if (ev.type === 'ended') {
      refreshAll();
    } else if (ev.type === 'log') {
      $('paLiveFeed').textContent = ev.msg;
    }
  });

  loadConfig().then(refreshAll);
})();
