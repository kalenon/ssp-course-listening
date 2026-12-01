import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [pagesArgument, workerArgument, ...flags] = process.argv.slice(2);
const local = flags.includes('--loopback');
const verifyTeacher = flags.includes('--teacher-token-stdin');

function target(value, label) {
  let address;
  try {
    address = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
  assert.ok(address.protocol === 'https:' || (
    local && address.protocol === 'http:' && address.hostname === '127.0.0.1'
  ), `${label} must use HTTPS`);
  assert.ok(!address.username && !address.password && !address.search && !address.hash, `${label} must not contain credentials or query data`);
  address.pathname = `${address.pathname.replace(/\/+$/u, '')}/`;
  return address;
}

async function request(address, expectedStatus, label, options = {}) {
  const response = await fetch(address, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  assert.equal(response.status, expectedStatus, `${label} status`);
  return response;
}

function assignment(source, variable) {
  const match = source.match(new RegExp(`^window\\.${variable}\\s*=\\s*([\\s\\S]+);\\s*$`, 'u'));
  assert.ok(match, `Missing ${variable} assignment`);
  return parseJson(match[1], variable);
}

function parseJson(content, label) {
  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`Invalid JSON in ${label}`);
  }
}

async function verifyPageService(pages, directory, workerOrigin) {
  const config = await request(new URL(`${directory}/service.js`, pages), 200, `${directory} service configuration`);
  assert.ok(assignment(await config.text(), 'listeningService') === workerOrigin, `${directory} API service origin mismatch`);
}

async function verifyStudentPage(pages, track, workerOrigin) {
  const address = new URL(`${track}/`, pages);
  const page = await request(address, 200, `${track} HTML`);
  assert.match(page.headers.get('Content-Type') || '', /^text\/html\b/iu);
  assert.ok(/name="listenerName"[^>]*\brequired\b/u.test(await page.text()), `${track} required name input was not found`);

  const manifest = await request(new URL('study.js', address), 200, `${track} study manifest`);
  const study = assignment(await manifest.text(), 'listeningStudy');
  assert.equal(study.track, track);
  assert.equal(study.version, track === 'track1' ? '20261201-mushra-v1' : '20261130-v2');
  const sample = study.panels[0][0];
  assert.match(sample, /^\d{3}$/u);
  assert.equal(study.systems.length, track === 'track1' ? 9 : 4);
  if (track === 'track1') {
    assert.equal(study.panels.length, 1);
    assert.equal(new Set(study.panels[0]).size, 20);
    assert.equal(study.practice.length, 2);
    assert.equal(new Set(study.practice).size, 2);
    assert.ok(study.practice.every((item) => study.panels[0].includes(item)));
    await request(new URL('player-worklet.js', address), 200, 'MUSHRA synchronized player');
  }
  const audioDirectory = track === 'track1' ? 'mushra' : 'audio';
  for (const system of study.reference ? [study.systems[0], 'ref'] : [study.systems[0]]) {
    assert.match(system, /^(?:\d{2}|ref)$/u);
    const audio = await request(new URL(`${audioDirectory}/${sample}/${system}.wav`, address), 200, `${track} WAV ${system}`);
    const bytes = Buffer.from(await audio.arrayBuffer());
    assert.ok(bytes.length > 44, `${track} WAV body length`);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
    assert.equal(bytes.readUInt16LE(22), 1, `${track} WAV channel count`);
    assert.equal(bytes.readUInt32LE(24), 16000, `${track} WAV sample rate`);
  }
  await verifyPageService(pages, track, workerOrigin);
  console.log(`${track}: required name, study manifest, WAV playback assets and Worker URL verified`);
}

async function verifyApi(pages, worker, token) {
  const student = new URL('/api/submissions', worker);
  const teacher = new URL('/api/teacher/submissions', worker);

  for (const [address, method, followedBy] of [
    [student, 'POST', 'Content-Type'],
    [teacher, 'GET', 'Authorization'],
  ]) {
    const preflight = await request(address, 204, `${method} CORS preflight`, {
      method: 'OPTIONS',
      headers: {
        Origin: pages.origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': followedBy.toLowerCase(),
      },
    });
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), pages.origin);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), method);
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers')?.toLowerCase(), followedBy.toLowerCase());
  }

  const unauth = await request(teacher, 401, 'anonymous teacher access', { headers: { Origin: pages.origin } });
  assert.equal(parseJson(await unauth.text(), 'anonymous teacher response').code, 'teacher_unauthorized');
  const invalid = await request(student, 400, 'intentionally invalid submission', {
    method: 'POST',
    headers: { Origin: pages.origin, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(parseJson(await invalid.text(), 'invalid rating response').code, 'invalid_track');
  console.log('Worker: CORS, anonymous teacher access denial and invalid submission rejection verified');

  if (token !== null) {
    const response = await request(teacher, 200, 'authenticated teacher access', {
      headers: { Origin: pages.origin, Authorization: `Bearer ${token}` },
    });
    assert.match(response.headers.get('Cache-Control') || '', /\bno-store\b/iu);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), pages.origin);
    const payload = parseJson(await response.text(), 'authenticated teacher response');
    assert.ok(Array.isArray(payload?.submissions), 'Expected teacher submissions response shape');
    console.log('Worker: authorized teacher response and no-store cache policy verified');
  }
}

async function main() {
  const usage = 'Usage: node verify_live.mjs <Pages project URL> <Worker origin> [--teacher-token-stdin] [--loopback]';
  assert.ok(pagesArgument && workerArgument && flags.every((flag) => ['--teacher-token-stdin', '--loopback'].includes(flag)), usage);
  const pages = target(pagesArgument, 'Pages URL');
  const worker = target(workerArgument, 'Worker origin');
  assert.equal(worker.pathname, '/', 'Worker argument must be an origin');
  const token = verifyTeacher ? readFileSync(0, 'utf8').trim() : null;
  assert.ok(token === null || /^[A-Za-z0-9_-]{32,128}$/u.test(token), 'Teacher token format does not match, or stdin was empty');

  await Promise.all([
    verifyStudentPage(pages, 'track1', worker.origin),
    verifyStudentPage(pages, 'track2', worker.origin),
    verifyPageService(pages, 'teacher', worker.origin),
    verifyApi(pages, worker, token),
  ]);
  console.log('Passed production-safe smoke verification. No ratings were sent.');
}

main().catch((error) => {
  // Do not serialize response objects, their content, or any credentials.
  console.error(`Verification failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
