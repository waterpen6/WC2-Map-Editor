const { spawn } = require('node:child_process');
const path = require('node:path');

const jobs = new Map();
function cancelImagePreview(owner, id) {
  const key = `${owner}:${id}`, job = jobs.get(key);
  if (!job) return false;
  jobs.delete(key); job.cancel(); return true;
}
function calculateImagePreview(owner, id, data) {
  if (typeof id !== 'string' || id.length > 100 || !(data instanceof ArrayBuffer)
    || data.byteLength < 16 || data.byteLength > 135_000_000) throw new Error('Invalid image preview request');
  const key = `${owner}:${id}`;
  if (jobs.has(key)) throw new Error('Duplicate image preview request');
  
  for (const [other, job] of jobs) if (other.startsWith(`${owner}:`)) { jobs.delete(other); job.cancel(); }
  const root = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  const executable = path.join(root, 'bin', process.platform === 'win32' ? 'wc2-image-preview.exe' : 'wc2-image-preview');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
    const chunks = []; let size = 0, diagnostic = '', settled = false;
    const finish = (error, result) => { if (settled) return; settled = true; jobs.delete(key); error ? reject(error) : resolve(result); };
    jobs.set(key, { cancel() { child.kill(); finish(new Error('Image preview calculation canceled')); } });
    child.on('error', finish);
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') finish(error); });
    child.stderr.on('data', bytes => { if (diagnostic.length < 8192) diagnostic += bytes.toString(); });
    child.stdout.on('data', bytes => {
      if (settled) return;
      size += bytes.length;
      if (size > 512 * 1024 * 1024) { child.kill(); finish(new Error('Image preview response exceeds calculation contract')); }
      else chunks.push(bytes);
    });
    child.on('close', code => {
      if (settled) return;
      if (code !== 0) { finish(new Error(diagnostic.trim() || `Image preview calculation exited: ${code}`)); return; }
      const result = Buffer.concat(chunks, size);
      finish(null, result.byteOffset === 0 && result.buffer.byteLength === size ? result.buffer : result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength));
    });
    child.stdin.end(Buffer.from(data));
  });
}
module.exports = { calculateImagePreview, cancelImagePreview };
