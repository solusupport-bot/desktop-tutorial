const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

test('montage accepts mixed source pixel aspect ratios and retains both segments', () => {
  const text = fs.readFileSync(path.join(__dirname, '../lib/media/mix_audio.js'), 'utf8');
  const filter = vm.runInNewContext(text + '\nREEL_SCALE_FILTER', {
    require: createRequire(path.join(__dirname, '../lib/media/mix_audio.js')), module: { exports: {} }, __dirname: path.join(__dirname, '../lib/media')
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lik-sar-test-'));
  try {
    const output = path.join(dir, 'result.mkv');
    execFileSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=red:s=320x180:r=10:d=0.5,setsar=1',
      '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=10:d=0.5,setsar=16/15',
      '-filter_complex', `[0:v]${filter},setpts=PTS-STARTPTS[a];[1:v]${filter},setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0[v]`,
      '-map', '[v]', '-c:v', 'ffv1', '-threads', '1', output]);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-count_frames', '-show_entries', 'stream=width,height,sample_aspect_ratio,nb_read_frames', '-of', 'json', output], {encoding:'utf8'}));
    assert.equal(probe.streams[0].width, 1080);
    assert.equal(probe.streams[0].height, 1920);
    assert.equal(probe.streams[0].sample_aspect_ratio, '1:1');
    assert.equal(Number(probe.streams[0].nb_read_frames), 10);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});
