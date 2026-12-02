(() => {
  'use strict';
  const study = window.listeningStudy;
  const service = window.listeningService;
  const workletURL = new URL('player-worklet.js', document.currentScript.src);
  const byId = (id) => document.getElementById(id);
  const variants = byId('variants');
  const playerStatus = byId('player-status');
  const submissionStatus = byId('save-status');
  const sampleCount = study.panels[0].length;
  const playerControls = ['playback', 'position', 'loop', 'loop-start', 'loop-end', 'reference'];
  const storagePrefix = `ssp-listening:${study.version}:`;
  let listener, draft, formalOrder, cards, slots, context, node, initialize, request, duration, storageAvailable;
  let generation = 0;
  let currentPosition = 0;
  let chosen = 0;
  let playing = false;
  let ready = false;
  let sending = false;
  let submissionError = '';

  function shuffled(values, seed) {
    const array = [...values];
    let hash = 2166136261;
    for (let index = 0; index < seed.length; index += 1) hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
    for (let index = array.length - 1; index > 0; index -= 1) {
      hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
      const other = Math.floor(hash / 4294967296 * (index + 1));
      [array[index], array[other]] = [array[other], array[index]];
    }
    return array;
  }

  function loadDraft() {
    const empty = { trained: false, index: 0, listened: {}, practice: {}, scores: {}, submitted: false };
    try {
      const saved = JSON.parse(localStorage.getItem(storagePrefix + listener));
      return saved && typeof saved === 'object' ? { ...empty, ...saved } : empty;
    } catch { return empty; }
  }

  function save() {
    try {
      localStorage.setItem(storagePrefix + listener, JSON.stringify(draft));
      storageAvailable = true;
    } catch { storageAvailable = false; }
  }

  function samples() { return draft.trained ? formalOrder : study.practice; }
  function currentSample() { return samples()[draft.index]; }
  function heardSet() { return draft.trained ? draft.listened : draft.practice; }
  function eachVersionHeard(sample, heard) { return ['ref', ...study.systems].every((slot) => heard[`${sample}/${slot}`]); }
  function scored(sample, slot) { return draft.scores[`${sample}/${slot}`]; }
  function complete(sample) {
    return eachVersionHeard(sample, draft.listened) && study.systems.every((slot) => Number.isFinite(scored(sample, slot))) &&
      study.systems.some((slot) => scored(sample, slot) === 100);
  }

  function text(tag, value, className) {
    const element = document.createElement(tag);
    if (value) element.textContent = value;
    if (className) element.className = className;
    return element;
  }

  function updateProgress() {
    const isFormal = draft.trained;
    const done = samples().map((sample) => isFormal ? complete(sample) : eachVersionHeard(sample, draft.practice));
    const count = done.filter(Boolean).length;
    byId('trial-total').textContent = sampleCount;
    byId('progress-text').textContent = `${isFormal ? '已完成' : '已练习'} ${count} / ${done.length} 条`;
    byId('progress').max = done.length;
    byId('progress').value = count;
    for (const [index, button] of [...byId('trial-nav').children].entries()) {
      button.classList.toggle('done', done[index]);
      button.setAttribute('aria-label', `第 ${index + 1} 条${done[index] ? '，已完成' : '，待完成'}`);
      if (index === draft.index) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
    byId('previous').disabled = sending || draft.index === 0;
    byId('next').disabled = sending || draft.index === done.length - 1;
    byId('switch-listener').disabled = sending;
    byId('begin-formal').hidden = isFormal;
    byId('begin-formal').disabled = count !== done.length;
    byId('download').hidden = !isFormal;
    byId('download').textContent = draft.submitted ? '已提交评分' : service ? '提交评分' : '导出评分文件';
    byId('download').disabled = !isFormal || count !== done.length || sending || draft.submitted;
    byId('save-copy').hidden = !isFormal || !submissionError || count !== done.length;
    const message = draft.submitted ? '评分已收到。' : sending ? '正在提交评分…' : submissionError || (!storageAvailable ?
      '当前浏览器无法保存进度。' : isFormal ? '听过所有版本并完成 20 条评分后可提交。' : '听完练习各版本后进入正式听评。');
    if (submissionStatus.textContent !== message) submissionStatus.textContent = message;
    if (isFormal) {
      const ratingsReady = study.systems.every((slot) => Number.isFinite(scored(currentSample(), slot)));
      const hasTopScore = study.systems.some((slot) => scored(currentSample(), slot) === 100);
      byId('trial-instruction').textContent = ratingsReady && !hasTopScore ? '请重听对照，并给与参考音一致的版本 100 分。' :
        '在同一位置切换参考音与各版本，评分 0–100。与参考音一致的版本请给 100 分。';
    }
  }

  function post(type, fields = {}) { node?.port.postMessage({ type, generation, ...fields }); }

  async function makePlayer() {
    if (!initialize) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) throw new Error('Web Audio unavailable');
      context = new Audio();
      const awake = context.resume();
      initialize = Promise.all([context.audioWorklet.addModule(workletURL), awake]).then(() => {
        node = new AudioWorkletNode(context, 'synchronized-player', { numberOfInputs: 0, outputChannelCount: [1] });
        node.port.onmessage = receivePlayback;
        node.connect(context.destination);
      }).catch(async (error) => {
        await context.close().catch(() => {});
        initialize = undefined;
        throw error;
      });
    }
    await initialize;
  }

  function setStatus(value) { if (playerStatus.textContent !== value) playerStatus.textContent = value; }

  function receivePlayback({ data }) {
    if (!draft || !ready || data.generation !== generation) return;
    currentPosition = data.seconds;
    chosen = data.variant;
    playing = data.playing;
    byId('position').value = currentPosition;
    byId('time').textContent = `${currentPosition.toFixed(2)} / ${duration.toFixed(2)} 秒`;
    byId('playback').textContent = playing ? '暂停' : '播放';
    byId('reference').setAttribute('aria-pressed', String(chosen === 0));
    let updated = false;
    const heard = heardSet();
    for (const [index, slot] of slots.entries()) {
      const key = `${currentSample()}/${slot}`;
      if (data.heard[index] && !heard[key]) {
        heard[key] = true;
        updated = true;
      }
      if (index === 0) byId('reference-status').textContent = heard[key] ? '已听' : '待播放';
      else {
        const { button, status, range } = cards[index - 1];
        button.setAttribute('aria-pressed', String(chosen === index));
        status.textContent = heard[key] ? '已听' : '待播放';
        if (range) range.disabled = !heard[key] || sending || draft.submitted;
      }
    }
    if (updated) { save(); updateProgress(); }
  }

  async function play(index) {
    if (!ready) return;
    try {
      await context.resume();
      post('play', { variant: index });
      setStatus('');
    } catch { setStatus('浏览器未能开始播放，请重新点击播放。'); }
  }

  function card(slot, index) {
    const view = text('article', '', 'variant');
    const header = text('div', '', 'variant-header');
    const label = `版本 ${String.fromCharCode(65 + index)}`;
    const button = text('button', label, 'secondary sound-choice');
    button.type = 'button';
    button.disabled = true;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => play(index + 1));
    const key = `${currentSample()}/${slot}`;
    const status = text('span', heardSet()[key] ? '已听' : '待播放', 'audio-status');
    header.append(button, status);
    view.append(header);
    let range;
    if (draft.trained) {
      const ratingLabel = text('label', '整体质量', 'rating-label');
      const value = text('output', String(draft.scores[key] ?? '—'), 'value');
      range = text('input');
      range.type = 'range';
      range.id = `score-${index}`;
      range.min = '0'; range.max = '100'; range.step = '0.1';
      range.value = draft.scores[key] ?? 50;
      range.setAttribute('aria-label', `${label} 整体质量`);
      range.setAttribute('aria-valuetext', Number.isFinite(draft.scores[key]) ? `${draft.scores[key]} 分` : '未评分');
      range.disabled = true;
      ratingLabel.htmlFor = range.id;
      value.htmlFor = range.id;
      ratingLabel.append(value);
      const slider = text('div', '', 'rating');
      slider.append(text('span', '0'), range, text('span', '100'));
      const assign = () => {
        if (range.disabled || sending || draft.submitted) return;
        const score = Number(range.value);
        draft.scores[key] = score;
        submissionError = '';
        value.textContent = score;
        range.setAttribute('aria-valuetext', `${score} 分`);
        save(); updateProgress();
      };
      range.addEventListener('input', assign);
      range.addEventListener('pointerup', assign);
      range.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); assign(); }
      });
      view.append(ratingLabel, slider);
    }
    variants.append(view);
    return { button, status, range };
  }

  async function showTrial(index) {
    const sample = samples()[index];
    if (!sample || sending) return;
    post('pause');
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    const ticket = ++generation;
    draft.index = index;
    chosen = 0;
    playing = false;
    ready = false;
    duration = 0;
    byId('position').value = 0;
    byId('loop').checked = false;
    byId('loop-start').value = 0;
    byId('loop-end').value = 0;
    byId('reference').setAttribute('aria-pressed', 'false');
    byId('reference-status').textContent = heardSet()[`${sample}/ref`] ? '已听' : '待播放';
    byId('playback').textContent = '播放';
    byId('time').textContent = '0.00 / 0.00 秒';
    for (const id of playerControls) byId(id).disabled = true;
    byId('retry-player').hidden = true;
    setStatus('正在加载本站音频…');
    byId('trial-title').textContent = draft.trained ? `正式听评 ${index + 1} / ${samples().length}` : `播放练习 ${index + 1} / ${samples().length}`;
    if (!draft.trained) byId('trial-instruction').textContent = '依次播放参考音和各版本，练习切换、定位和区间循环。';
    slots = ['ref', ...shuffled(study.systems, `${listener}/${draft.trained}/${sample}/${study.version}`)];
    variants.replaceChildren();
    cards = slots.slice(1).map(card);
    save(); updateProgress();
    byId('trial-title').focus();
    try {
      await makePlayer();
      const waveforms = await Promise.all(slots.map(async (slot) => {
        const response = await fetch(`mushra/${sample}/${slot}.wav`, { signal });
        if (!response.ok) throw new Error('File unavailable');
        const audio = await context.decodeAudioData(await response.arrayBuffer());
        return audio.getChannelData(0).slice();
      }));
      if (signal.aborted || ticket !== generation) return;
      if (!waveforms.every((wave) => wave.length === waveforms[0].length)) throw new Error('Audio length mismatch');
      duration = waveforms[0].length / context.sampleRate;
      byId('position').max = duration;
      byId('loop-start').max = duration;
      byId('loop-end').max = duration;
      byId('loop-end').value = Math.floor(duration * 100) / 100;
      ready = true;
      node.port.postMessage({ type: 'load', generation, buffers: waveforms }, waveforms.map((wave) => wave.buffer));
      for (const id of playerControls) byId(id).disabled = false;
      for (const item of cards) item.button.disabled = false;
      setStatus('');
    } catch {
      if (signal.aborted || ticket !== generation) return;
      setStatus('音频加载失败，请检查网络，或使用新版 Chrome、Edge 或 Safari 后重试。');
      byId('retry-player').hidden = false;
    }
  }

  function renderNavigation() {
    byId('trial-nav').replaceChildren(...samples().map((_, index) => {
      const button = text('button', String(index + 1));
      button.type = 'button';
      button.addEventListener('click', () => showTrial(index));
      return button;
    }));
  }

  function setLoop() {
    const enabled = byId('loop').checked;
    const start = byId('loop-start').valueAsNumber;
    const end = byId('loop-end').valueAsNumber;
    if (enabled && (!(start >= 0 && end <= duration && end - start >= 0.5 - 1e-9))) {
      byId('loop').checked = false;
      post('loop', { enabled: false });
      setStatus('请在音频范围内设置至少 0.50 秒的循环区间。');
      return;
    }
    post('loop', { enabled, start, end });
    setStatus('');
  }

  function payload() {
    return { track: study.track, version: study.version, listenerName: listener,
      ratings: [...formalOrder].sort().flatMap((sample) => study.systems.map((system) =>
        ({ sample, system, score: scored(sample, system) }))) };
  }

  function exportCopy() {
    const file = URL.createObjectURL(new Blob([JSON.stringify(payload(), null, 2)], { type: 'application/json' }));
    const link = text('a');
    link.href = file;
    link.download = `${study.track}_ratings_${study.version}.json`;
    document.body.append(link);
    link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(file), 3000);
  }

  byId('trial-total').textContent = sampleCount;
  byId('entry-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const field = byId('listener');
    const name = field.value.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if (!/\p{L}/u.test(name) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name) || Array.from(name).length > 60) {
      byId('entry-error').textContent = '请输入有效的姓名。';
      byId('entry-error').hidden = false;
      field.setAttribute('aria-invalid', 'true'); field.focus(); return;
    }
    byId('entry-error').hidden = true;
    field.removeAttribute('aria-invalid');
    listener = name;
    field.value = name;
    formalOrder = shuffled(study.panels[0], `${listener}/${study.version}`);
    draft = loadDraft();
    submissionError = '';
    byId('listener-name').textContent = name;
    byId('listener-name').title = name;
    byId('entry').hidden = true;
    byId('session').hidden = false;
    renderNavigation();
    showTrial(samples()[draft.index] ? draft.index : 0);
  });

  byId('switch-listener').addEventListener('click', () => {
    post('pause'); request?.abort(); ready = false; generation += 1;
    byId('session').hidden = true; byId('entry').hidden = false;
    byId('listener').focus(); byId('listener').select();
  });
  byId('begin-formal').addEventListener('click', () => {
    if (!study.practice.every((sample) => eachVersionHeard(sample, draft.practice))) return;
    draft.trained = true;
    renderNavigation(); showTrial(0);
  });
  byId('previous').addEventListener('click', () => showTrial(draft.index - 1));
  byId('next').addEventListener('click', () => showTrial(draft.index + 1));
  byId('retry-player').addEventListener('click', () => showTrial(draft.index));
  byId('playback').addEventListener('click', () => playing ? post('pause') : play(chosen));
  byId('reference').addEventListener('click', () => play(0));
  byId('position').addEventListener('input', (event) => post('seek', { seconds: Number(event.target.value) }));
  for (const id of ['loop', 'loop-start', 'loop-end']) byId(id).addEventListener('change', setLoop);
  byId('save-copy').addEventListener('click', exportCopy);

  byId('download').addEventListener('click', async () => {
    if (!draft.trained || sending || draft.submitted || !formalOrder.every(complete)) return;
    if (!service) { exportCopy(); return; }
    sending = true;
    submissionError = '';
    post('pause');
    document.querySelector('.panel').inert = true;
    updateProgress();
    try {
      const result = await fetch(new URL('/api/submissions', service), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload()), signal: AbortSignal.timeout(15000),
      });
      if (result.status === 409) submissionError = '此姓名已有一份不同的评分。请确认姓名，或下载评分备份。';
      else if (!result.ok || (await result.json()).accepted !== true) submissionError = '提交失败，请重试或下载评分备份。';
      else { draft.submitted = true; save(); }
    } catch { submissionError = '提交失败，请重试或下载评分备份。'; }
    finally {
      sending = false;
      document.querySelector('.panel').inert = false;
      if (draft.submitted) for (const { range } of cards) if (range) range.disabled = true;
      updateProgress();
    }
  });
})();
