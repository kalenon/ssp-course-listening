(() => {
  'use strict';

  const study = window.listeningStudy;
  const byId = (id) => document.getElementById(id);
  const entry = byId('entry');
  const listenerInput = byId('listener');
  const session = byId('session');
  const trialNav = byId('trial-nav');
  const reference = byId('reference');
  const variants = byId('variants');
  const download = byId('download');
  const saveStatus = byId('save-status');
  const service = window.listeningService;
  const storagePrefix = `ssp-listening:${study.version}:${study.track}:`;
  let listener;
  let samples;
  let state;
  let activeAudio;
  let canSave;
  let exported;
  let submitting = false;
  let submissionError = '';

  function nameHash(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
    }
    return hash >>> 0;
  }

  function shuffled(values, seedText) {
    const result = [...values];
    let seed = 2166136261;
    for (const char of seedText) {
      seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
    }
    for (let index = result.length - 1; index > 0; index -= 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const partner = Math.floor(seed / 4294967296 * (index + 1));
      [result[index], result[partner]] = [result[partner], result[index]];
    }
    return result;
  }

  function readState() {
    const restored = { index: 0, heard: {}, scores: {}, submitted: false };
    canSave = true;
    let stored;
    try {
      stored = localStorage.getItem(storagePrefix + listener);
    } catch {
      canSave = false;
      return restored;
    }
    try {
      const saved = JSON.parse(stored);
      if (!saved || typeof saved !== 'object') return restored;
      if (Number.isInteger(saved.index) && samples[saved.index]) restored.index = saved.index;
      for (const sample of samples) {
        for (const system of [...study.systems, 'ref']) {
          const key = `${sample}/${system}`;
          if (saved.heard?.[key] === true) restored.heard[key] = true;
          const score = saved.scores?.[key];
          if (system !== 'ref' && restored.heard[key] && Number.isInteger(score) && score >= 0 && score <= 100) {
            restored.scores[key] = score;
          }
        }
      }
      restored.submitted = saved.submitted === true && samples.every((sample) =>
        study.systems.every((system) => Number.isInteger(restored.scores[`${sample}/${system}`])) &&
        (!study.reference || restored.heard[`${sample}/ref`] === true));
    } catch {
      return { index: 0, heard: {}, scores: {}, submitted: false };
    }
    return restored;
  }

  function save() {
    try {
      localStorage.setItem(storagePrefix + listener, JSON.stringify(state));
      canSave = true;
    } catch {
      canSave = false;
    }
  }

  function complete(sample) {
    return (!study.reference || state.heard[`${sample}/ref`] === true) &&
      study.systems.every((system) => Number.isInteger(state.scores[`${sample}/${system}`]));
  }

  function updateProgress() {
    const total = samples.filter(complete).length;
    byId('progress').max = samples.length;
    byId('progress').value = total;
    byId('progress-text').textContent = `已完成 ${total} / ${samples.length} 条`;
    byId('listener-name').textContent = listener;
    byId('listener-name').title = listener;
    download.disabled = total !== samples.length || submitting || (Boolean(service) && state.submitted);
    download.textContent = service ? (state.submitted ? '已提交评分' : '提交评分') : '导出评分文件';
    byId('switch-listener').disabled = submitting;
    byId('save-copy').hidden = !service || !submissionError || total !== samples.length;
    let message = service ? '全部评完后可提交。' : '全部评完后可导出。';
    if (state.submitted) message = '评分已收到。';
    else if (submitting) message = '正在提交评分…';
    else if (submissionError) message = submissionError;
    else if (exported) message = '评分文件已生成，请交给老师。';
    else if (total === samples.length) message = service ? '听评已完成，请提交。' : '听评已完成，请导出评分文件。';
    else if (!canSave) message = '当前浏览器无法续评，请在关闭网页前完成评分。';
    if (saveStatus.textContent !== message) saveStatus.textContent = message;

    [...trialNav.children].forEach((button, index) => {
      const done = complete(samples[index]);
      button.classList.toggle('done', done);
      button.setAttribute('aria-label', `第 ${index + 1} 条${done ? '，已完成' : '，待完成'}`);
      if (index === state.index) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
  }

  function create(tag, className, label) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (label !== undefined) element.textContent = label;
    return element;
  }

  function audioCard(sample, system, position) {
    const isReference = system === 'ref';
    const key = `${sample}/${system}`;
    const label = isReference ? '编解码前的输入' : `版本 ${String.fromCharCode(65 + position)}`;
    const card = create('article', isReference ? 'variant reference-card' : 'variant');
    const heading = create('div', 'variant-header');
    const status = create('span', 'audio-status');
    const audio = create('audio');
    const issue = create('div', 'sound-error');
    const retry = create('button', '', '重新加载');
    const url = `audio/${sample}/${system}.wav`;
    const playPrompt = isReference ? '请播放对照 · 无需评分' : '请先播放';
    let range;
    let value;

    status.textContent = state.heard[key] ? (isReference ? '已听 · 无需评分' : '已听') : playPrompt;
    heading.append(create('h3', '', label), status);
    audio.controls = true;
    audio.preload = 'metadata';
    audio.setAttribute('controlsList', 'nodownload noplaybackrate');
    audio.setAttribute('aria-label', `播放${label}`);
    issue.hidden = true;
    const loadError = create('p', 'warning', '音频加载失败。');
    issue.append(loadError, retry);
    card.append(heading, audio, issue);

    if (!isReference) {
      const row = create('label', 'rating-label', '整体质量');
      value = create('output', 'value');
      value.textContent = state.scores[key] ?? '—';
      range = create('input');
      range.type = 'range';
      range.id = `quality-${position}`;
      range.min = '0';
      range.max = '100';
      range.step = '1';
      range.value = state.scores[key] ?? 50;
      range.disabled = !state.heard[key] || state.submitted;
      range.setAttribute('aria-label', `${label}整体质量，0 至 100 分`);
      range.setAttribute('aria-valuetext', typeof state.scores[key] === 'number' ? `${state.scores[key]} 分` : '未评分');
      row.htmlFor = range.id;
      value.htmlFor = range.id;
      row.append(value);
      const slider = create('div', 'rating');
      const lower = create('span', '', '0');
      const upper = create('span', '', '100');
      lower.setAttribute('aria-hidden', 'true');
      upper.setAttribute('aria-hidden', 'true');
      slider.append(lower, range, upper);
      card.append(row, slider);

      const rate = () => {
        if (range.disabled || state.submitted || submitting) return;
        const score = Number(range.value);
        if (state.scores[key] === score) return;
        state.scores[key] = score;
        exported = false;
        submissionError = '';
        value.textContent = score;
        range.setAttribute('aria-valuetext', `${score} 分`);
        save();
        updateProgress();
      };
      range.addEventListener('input', rate);
      range.addEventListener('pointerup', rate);
      range.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          rate();
        }
      });
    }

    const markHeard = () => {
      if (state.heard[key]) return;
      state.heard[key] = true;
      status.textContent = isReference ? '已听 · 无需评分' : '已听';
      if (range && !state.submitted) range.disabled = false;
      save();
      updateProgress();
    };

    audio.addEventListener('play', () => {
      if (activeAudio && activeAudio !== audio) activeAudio.pause();
      activeAudio = audio;
    });
    audio.addEventListener('timeupdate', () => {
      const secondsPlayed = audio.played.length ? audio.played.end(0) - audio.played.start(0) : 0;
      if (secondsPlayed >= Math.min(0.9, audio.duration * 0.6)) markHeard();
    });
    audio.addEventListener('loadedmetadata', () => { issue.hidden = true; });
    audio.addEventListener('error', () => { issue.hidden = false; });
    retry.addEventListener('click', () => { audio.load(); });
    audio.src = url;
    return card;
  }

  function pauseAudio() {
    activeAudio?.pause();
    activeAudio = undefined;
  }

  function showTrial(index, focus = true) {
    if (!samples[index]) return;
    pauseAudio();
    state.index = index;
    const sample = samples[index];
    const title = byId('trial-title');
    title.textContent = `第 ${index + 1} / ${samples.length} 条语音`;
    byId('trial-instruction').textContent = study.reference ?
      '先听输入作为对照，再为各重建版本打分。' : '比较同一句话的各个增强版本，为每个版本打分。';
    byId('previous').disabled = index === 0;
    byId('previous-bottom').disabled = index === 0;
    byId('next').disabled = index === samples.length - 1;
    byId('next-bottom').disabled = index === samples.length - 1;
    reference.replaceChildren(...(study.reference ? [audioCard(sample, 'ref', 0)] : []));
    const systemOrder = shuffled(study.systems, `${study.track}/${listener}/${sample}`);
    variants.replaceChildren(...systemOrder.map((system, position) => audioCard(sample, system, position)));
    save();
    updateProgress();
    if (focus) title.focus();
  }

  function start(name) {
    listener = name;
    const panel = study.panels[nameHash(listener) % study.panels.length];
    samples = shuffled(panel, `${study.track}/${listener}`);
    exported = false;
    submissionError = '';
    state = readState();
    trialNav.replaceChildren(...samples.map((_, index) => {
      const button = create('button', '', String(index + 1));
      button.type = 'button';
      button.addEventListener('click', () => showTrial(index));
      return button;
    }));
    entry.hidden = true;
    session.hidden = false;
    showTrial(state.index);
  }

  byId('trial-total').textContent = study.panels[0].length;
  byId('submit-guide').textContent = service ? '可以反复播放和切换。完成后直接在线提交评分。' : '可以反复播放和切换。完成后导出评分文件，交给老师。';
  byId('entry-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = listenerInput.value.normalize('NFC').replace(/\s+/gu, ' ').trim();
    const error = byId('entry-error');
    if (!/\p{L}/u.test(name) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name) || Array.from(name).length > 60) {
      error.textContent = '请输入有效的姓名。';
      error.hidden = false;
      listenerInput.setAttribute('aria-invalid', 'true');
      listenerInput.focus();
      return;
    }
    error.hidden = true;
    listenerInput.removeAttribute('aria-invalid');
    listenerInput.value = name;
    start(name);
  });
  byId('switch-listener').addEventListener('click', () => {
    pauseAudio();
    save();
    reference.replaceChildren();
    variants.replaceChildren();
    session.hidden = true;
    entry.hidden = false;
    listenerInput.focus();
    listenerInput.select();
  });
  for (const id of ['previous', 'previous-bottom']) {
    byId(id).addEventListener('click', () => showTrial(state.index - 1));
  }
  for (const id of ['next', 'next-bottom']) {
    byId(id).addEventListener('click', () => showTrial(state.index + 1));
  }

  function submission() {
    const ratings = [...samples].sort().flatMap((sample) => study.systems.map((system) => ({
      sample,
      system,
      score: state.scores[`${sample}/${system}`],
    })));
    return { track: study.track, version: study.version, listenerName: listener, ratings };
  }

  function saveCopy() {
    if (!samples.every(complete)) return;
    const payload = JSON.stringify(submission(), null, 2);
    const blobUrl = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = create('a');
    link.href = blobUrl;
    link.download = `${study.track}_ratings_${study.version}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);
    exported = true;
    updateProgress();
  }

  byId('save-copy').addEventListener('click', saveCopy);
  download.addEventListener('click', async () => {
    if (!samples.every(complete) || submitting || state.submitted) return;
    if (!service) {
      saveCopy();
      return;
    }
    submitting = true;
    submissionError = '';
    document.querySelector('.panel').inert = true;
    updateProgress();
    try {
      const response = await fetch(new URL('/api/submissions', service), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submission()),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 409) {
        submissionError = '此姓名已有不同的评分，请联系老师核对。';
      } else if (!response.ok || (await response.json()).accepted !== true) {
        submissionError = '暂时无法提交，请重试或下载评分备份。';
      } else {
        state.submitted = true;
        save();
        for (const range of variants.querySelectorAll('input[type="range"]')) range.disabled = true;
      }
    } catch {
      submissionError = '暂时无法提交，请重试或下载评分备份。';
    } finally {
      submitting = false;
      document.querySelector('.panel').inert = false;
      updateProgress();
    }
  });
})();
