import { writeFile } from 'node:fs/promises';

const address = new URL(process.env.LISTENING_API_ORIGIN ?? '');
if (address.protocol !== 'https:' || address.username || address.password || address.pathname !== '/' || address.search || address.hash) {
  throw new Error('LISTENING_API_ORIGIN must be the HTTPS origin of the rating service.');
}
for (const directory of ['track1', 'track2', 'teacher']) {
  await writeFile(`pages/${directory}/service.js`, `window.listeningService = ${JSON.stringify(address.origin)};\n`, 'utf8');
}
