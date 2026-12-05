'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = ['state', 'devices', 'error', 'turn', 'note', 'summary', 'companion', 'share', 'share-hidden', 'va:event', 'pa:event'];

contextBridge.exposeInMainWorld('copilot', {
  on(channel, fn) {
    if (!EVENTS.includes(channel)) return () => {};
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
  state: () => ipcRenderer.invoke('state'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (p) => ipcRenderer.invoke('settings:save', p),
  listMeetings: () => ipcRenderer.invoke('meeting:list'),
  getMeeting: (id) => ipcRenderer.invoke('meeting:get', id),
  createMeeting: () => ipcRenderer.invoke('meeting:create'),
  saveMeeting: (m) => ipcRenderer.invoke('meeting:save', m),
  deleteMeeting: (id) => ipcRenderer.invoke('meeting:delete', id),
  startListening: (id) => ipcRenderer.invoke('listen:start', id),
  stopListening: () => ipcRenderer.invoke('listen:stop'),
  summarise: (id) => ipcRenderer.invoke('brain:summarise', id),
  clarify: (brief) => ipcRenderer.invoke('brain:clarify', brief),
  addNote: (t) => ipcRenderer.invoke('note:add', t),
  exportDocx: (id) => ipcRenderer.invoke('export:docx', id),
  doctor: () => ipcRenderer.invoke('doctor'),
  companionInfo: () => ipcRenderer.invoke('companion:info'),
  companionToggle: (on) => ipcRenderer.invoke('companion:toggle', on),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  testSpeaker: (output) => ipcRenderer.invoke('devices:testSpeaker', output),
  testMic: (opts) => ipcRenderer.invoke('devices:testMic', opts),
  selectDevices: (sel) => ipcRenderer.invoke('devices:select', sel),
  openFolder: () => ipcRenderer.invoke('open:folder'),
  resetOverlay: () => ipcRenderer.invoke('overlay:reset'),
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  aiSignIn: (which) => ipcRenderer.invoke('ai:signin', which),
  aiUse: (provider) => ipcRenderer.invoke('ai:use', provider),
  practiceLesson: (opts, brief) => ipcRenderer.invoke('practice:lesson', opts, brief),
  practiceTurn: (opts, brief) => ipcRenderer.invoke('practice:turn', opts, brief),
  practiceReport: (opts, brief) => ipcRenderer.invoke('practice:report', opts, brief),
  practiceTranscribe: (wav, terms) => ipcRenderer.invoke('practice:transcribe', wav, terms),
  vaStart: (cfg) => ipcRenderer.invoke('va:start', cfg),
  vaStop: () => ipcRenderer.invoke('va:stop'),
  vaSay: (text, cfg) => ipcRenderer.invoke('va:say', text, cfg),
  vaSpokeDone: () => ipcRenderer.invoke('va:spoke-done'),
  paGetConfig: () => ipcRenderer.invoke('pa:getConfig'),
  paSaveConfig: (p) => ipcRenderer.invoke('pa:saveConfig', p),
  paStatus: () => ipcRenderer.invoke('pa:status'),
  paStartServer: (port) => ipcRenderer.invoke('pa:startServer', port),
  paStopServer: () => ipcRenderer.invoke('pa:stopServer'),
  paCall: (to, name) => ipcRenderer.invoke('pa:call', to, name),
  paCampaignStart: (leads) => ipcRenderer.invoke('pa:campaignStart', leads),
  paCampaignStop: () => ipcRenderer.invoke('pa:campaignStop'),
  paCalls: () => ipcRenderer.invoke('pa:calls'),
  paClearCalls: () => ipcRenderer.invoke('pa:clearCalls'),
  paSimulate: (opts) => ipcRenderer.invoke('pa:simulate', opts),
});
