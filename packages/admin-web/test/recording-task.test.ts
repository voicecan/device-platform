import assert from 'node:assert/strict';
import test from 'node:test';
import { recordingTask, recordingVerificationTask } from '../src/recording-task.js';
test('download task starts from local files without requiring an MCP connection',()=>{
 const task=recordingTask({mode:'download',locale:'zh-CN'});assert.ok(task.includes('不需要连接设备平台'));assert.ok(!task.includes('申请临时下载链接'));assert.ok(task.includes('无法总结'));
});
test('metadata permission never instructs an agent to fetch audio',()=>{
 const task=recordingTask({mode:'metadata',locale:'zh-CN',serverName:'voicecan_elio'});assert.ok(task.includes('不申请下载链接'));assert.ok(task.includes('不声称已经读取音频'));
});
test('connection verification uses a read-only search and accepts an empty response', () => {
  const serverName = 'voicecan_8790_test_audio';
  for (const locale of ['zh-CN', 'en'] as const) {
    const task = recordingVerificationTask({ locale, serverName });
    assert.match(task, /voicecan_8790_test_audio.*voicecan\.recordings\.search\(\{"status":"synced","limit":1\}\)/);
    assert.match(task, locale === 'zh-CN' ? /空列表.*不申请下载链接/ : /empty result.*Do not request download links/);
    assert.doesNotMatch(task, /voicecan\.recordings\.create_download_link/);
  }
});
test('specific recording task preserves identity and requires verified decoding and consent', () => {
  const task = recordingTask({ mode: 'recordings', locale: 'zh-CN', recordingId: 'file_abc', serverName: 'voicecan_elio' });
  assert.match(task, /voicecan_elio.*recordings\.get.*"file_abc".*只处理这一条/);
  assert.match(task, /voicecan\.recordings\.create_download_link/);
  assert.doesNotMatch(task, /列出已同步录音|等我选/);
  for (const requirement of ['SHA-256', '撤销链接', '文件头', '上传录音到其他服务前先征得我同意', '没有可靠语音', '回听时间点']) {
    assert.ok(task.includes(requirement));
  }
});

test('English recording tasks follow the page language and retain the same access boundaries', () => {
  const download = recordingTask({ mode: 'download', locale: 'en' });
  const metadata = recordingTask({ mode: 'metadata', locale: 'en' });
  const recording = recordingTask({ mode: 'recordings', locale: 'en', recordingId: 'file_abc' });
  for (const task of [download, metadata, recording]) assert.doesNotMatch(task, /\p{Script=Han}/u);
  assert.match(download, /Ask me before uploading audio/);
  assert.match(metadata, /Do not request download links/);
  assert.match(recording, /"file_abc".*SHA-256.*revoke the link.*ask me before uploading/s);
  assert.doesNotMatch(recording, /List synced recordings|wait for me to choose/);
});
