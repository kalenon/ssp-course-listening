(() => {
  'use strict';
  const element = (id) => document.getElementById(id);
  const stats = window.listeningDashboard;
  const service = window.listeningService;
  const tokenInput = element('teacher-token');
  const status = element('status');
  let records;
  let teams;

  function node(tag, text) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function table(columns, rows) {
    const wrapper = node('div');
    wrapper.className = 'table-wrap';
    const grid = node('table');
    const header = grid.createTHead().insertRow();
    for (const label of columns) {
      const heading = node('th', label);
      heading.scope = 'col';
      header.append(heading);
    }
    const body = grid.createTBody();
    for (const row of rows) {
      const cells = body.insertRow();
      for (const value of row) cells.insertCell().textContent = value;
    }
    wrapper.append(grid);
    return wrapper;
  }

  function display() {
    if (!records) return;
    for (const [track, study] of Object.entries(stats)) {
      const section = element(track);
      const track1 = track === 'track1';
      const mushra = Boolean(study.version);
      const trackRecords = records.filter((record) => record.track === track);
      const selected = trackRecords.filter((record) => !study.version || record.version === study.version);
      const valid = mushra ? selected.filter((record) => record.mushra?.eligible === true) : selected;
      const heading = node('h2', (track1 ? 'Track 1 语音增强' : 'Track 2 语音编解码') + (mushra ? ' · MUSHRA' : ''));
      const panelCounts = study.panels.map((panel) => selected.filter((record) => panel.includes(record.ratings[0]?.sample)).length);
      const distribution = mushra ? `计入 ${valid.length} 份，筛除 ${selected.length - valid.length} 份。` :
        panelCounts.map((count, i) => `第 ${i + 1} 组 ${count} 人`).join(' · ');
      section.replaceChildren(heading, node('p', `已收到 ${selected.length} 份完整评分。${distribution}`));
      if (trackRecords.length !== selected.length) section.append(node('p', `旧版对比听评另有 ${trackRecords.length - selected.length} 份，包含在下载记录里。`));
      if (!selected.length) continue;

      const counts = Object.fromEntries(study.systems.map((system) => [system, 0]));
      const sums = { ...counts };
      for (const { ratings } of valid) {
        for (const { system, score } of ratings) {
          if (!Object.hasOwn(sums, system)) continue;
          sums[system] += Math.round(score * 10);
          counts[system] += 1;
        }
      }
      const means = Object.fromEntries(study.systems.filter((system) => counts[system]).map((system) => [system, sums[system] / (10 * counts[system])]));
      const order = Object.keys(means).sort((left, right) => means[right] - means[left]);
      const rows = order.map((system) => {
        const ahead = order.filter((other) => sums[other] * counts[system] > sums[system] * counts[other]).length;
        const tied = order.filter((other) => sums[other] * counts[system] === sums[system] * counts[other]).length;
        const rank = ahead + (tied + 1) / 2;
        const score = track1 ? 20 * (order.length - rank) / (order.length - 1) : 0.30 * means[system];
        return [teams?.[track]?.[system] || `系统 ${system}`, `${rank}`, counts[system], means[system].toFixed(2), score.toFixed(2)];
      });
      if (rows.length) section.append(table(['参评系统', '听评名次', '有效评分', '平均听评分', track1 ? '听评得分 / 20' : '听评得分 / 30'], rows));

      const details = node('details');
      details.append(node('summary', '查看已提交的姓名和时间'));
      const header = ['听评人姓名', '提交时间'];
      if (mushra) header.push('筛查结果', '隐藏参考低于 90', '中档锚点高于 90');
      details.append(table(header, selected.map((record) => {
        const row = [record.listenerName, record.submittedAt ? new Date(record.submittedAt).toLocaleString('zh-CN') : '—'];
        if (mushra) row.push(record.mushra?.eligible ? '计入' : '筛除', record.mushra?.referenceLow ?? '—', record.mushra?.midAnchorHigh ?? '—');
        return row;
      })));
      section.append(details);
    }
    element('results').hidden = false;
  }

  element('teacher-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!service) {
      status.textContent = '评分后台尚未接通。';
      return;
    }
    element('refresh').disabled = true;
    status.textContent = '正在查询…';
    try {
      const response = await fetch(new URL('/api/teacher/submissions', service), {
        headers: { Authorization: `Bearer ${tokenInput.value.trim()}` },
        signal: AbortSignal.timeout(15000),
        cache: 'no-store',
      });
      if (response.status === 401 || response.status === 403) throw new Error('访问密钥无效或当前页面没有访问权限。');
      if (!response.ok) throw new Error('暂时无法查询，请稍后重试。');
      const data = await response.json();
      if (!Array.isArray(data.submissions)) throw new Error('评分后台返回了无法读取的结果。');
      records = data.submissions;
      display();
      status.textContent = '已获取最新统计。';
    } catch (error) {
      status.textContent = error instanceof Error && !['TypeError', 'TimeoutError'].includes(error.name) ? error.message : '暂时无法查询，请稍后重试。';
    } finally {
      element('refresh').disabled = false;
      tokenInput.value = '';
    }
  });

  element('mapping').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 64000) throw new Error();
      const data = JSON.parse(await file.text());
      if (!Object.entries(stats).every(([track, study]) => study.systems.every((system) =>
        typeof data[track]?.[system] === 'string' && data[track][system].trim()))) throw new Error();
      teams = data;
      element('mapping-status').textContent = '队伍对照表已在本机载入。';
      display();
    } catch {
      element('mapping-status').textContent = '请选用教师私有目录的「网页队伍对照.json」。';
    }
  });

  element('export').addEventListener('click', () => {
    if (!records) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ submissions: records }, null, 2)], { type: 'application/json' }));
    const link = node('a');
    link.href = url;
    link.download = '听评评分记录.json';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 3000);
  });

  element('logout').addEventListener('click', () => {
    records = undefined;
    teams = undefined;
    for (const track of Object.keys(stats)) element(track).replaceChildren();
    tokenInput.value = '';
    element('mapping').value = '';
    element('mapping-status').textContent = '在本机读取教师私有对照表。';
    element('results').hidden = true;
    status.textContent = '页面上的统计已清除。';
    tokenInput.focus();
  });
})();
